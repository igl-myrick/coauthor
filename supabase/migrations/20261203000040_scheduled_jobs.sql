-- Scheduled jobs: purge documents left in Trash for 30 days, and hard-delete tombstones
-- past the 180-day sync horizon (spec §2 lifecycle, §6.5, §6.6).

-- Purges every document trashed more than 30 days ago. Returns how many it purged.
create function public.purge_expired_trash()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_count int := 0;
begin
  for v_id in
    select id from public.documents
    where deleted_at < now() - interval '30 days' and purged_at is null
    for update
  loop
    perform public.purge_document(v_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Hard-deletes tombstones older than p_retention: revoked grants, purged documents (with
-- any grants, invites and share links left on them), and applied_mutations rows. Then
-- raises sync_horizon to the highest change_seq among the deleted grants and documents
-- (never lowering it), so a client whose cursor is older does a full pull instead of
-- missing a deletion. Returns the number of rows deleted.
create function public.cleanup_tombstones(p_retention interval default interval '180 days')
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff timestamptz := now() - p_retention;
  v_grants int;
  v_grants_max bigint;
  v_documents int;
  v_documents_max bigint;
  v_mutations int;
begin
  with deleted as (
    delete from public.access_grants
    where revoked_at < v_cutoff
       or (resource_type = 'document'
           and resource_id in (select id from public.documents where purged_at < v_cutoff))
    returning change_seq
  )
  select count(*), max(change_seq) into v_grants, v_grants_max from deleted;

  delete from public.invites
  where resource_type = 'document'
    and resource_id in (select id from public.documents where purged_at < v_cutoff);
  delete from public.share_links
  where resource_type = 'document'
    and resource_id in (select id from public.documents where purged_at < v_cutoff);

  with deleted as (
    delete from public.documents where purged_at < v_cutoff
    returning change_seq
  )
  select count(*), max(change_seq) into v_documents, v_documents_max from deleted;

  with deleted as (
    delete from public.applied_mutations where applied_at < v_cutoff
    returning 1
  )
  select count(*) into v_mutations from deleted;

  update public.sync_horizon
  set seq = greatest(seq, coalesce(v_grants_max, 0), coalesce(v_documents_max, 0));

  return v_grants + v_documents + v_mutations;
end;
$$;

revoke execute on function public.purge_expired_trash(), public.cleanup_tombstones(interval)
  from public, anon, authenticated;

-- Daily, at quiet hours (UTC). Scheduling by name replaces an existing job of that name.
select cron.schedule('coauthor-purge-expired-trash', '15 3 * * *', 'select public.purge_expired_trash()');
select cron.schedule('coauthor-cleanup-tombstones', '45 3 * * *', 'select public.cleanup_tombstones()');

-- Fixes from the whole-branch review ---------------------------------------------------
-- Earlier migrations are never edited; the objects they created are replaced here.

-- A non-finite timestamp ('infinity') would pin last_opened_at or *_changed_at forever.
create or replace function public._m_timestamptz(p_payload jsonb, p_key text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  v_value timestamptz;
begin
  if not p_payload ? p_key then
    return null;
  end if;
  if jsonb_typeof(p_payload -> p_key) <> 'string' then
    raise exception 'invalid: % must be a timestamp', p_key;
  end if;
  v_value := (p_payload ->> p_key)::timestamptz;
  if not isfinite(v_value) then
    raise exception 'invalid: % must be a finite timestamp', p_key;
  end if;
  return v_value;
exception
  when data_exception then
    raise exception 'invalid: % must be a timestamp', p_key;
end;
$$;

-- The replay check asks has_role instead of comparing the role name (Global Constraints:
-- no code computes a role except effective_role).
create or replace function public._m_document_create(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := public._m_uuid(p_payload, 'id');
  v_grant_id uuid := public._m_uuid(p_payload, 'ownerGrantId');
  v_title text := public._m_text(p_payload, 'title', '');
  v_allow_copies boolean := public._m_bool(p_payload, 'allowCopies', true);
begin
  if not (public._is_uuidv7(v_id) and public._is_uuidv7(v_grant_id)) then
    raise exception 'invalid: ids must be UUIDv7';
  end if;
  if exists (select 1 from public.documents where id = v_id) then
    -- A replay whose applied_mutations row was pruned: the caller's own live grant, and
    -- the caller still owns the document.
    if public.has_role(p_user, 'document', v_id, 'owner') and exists (
      select 1 from public.access_grants
      where id = v_grant_id and resource_type = 'document' and resource_id = v_id
        and principal_type = 'user' and principal_id = p_user and revoked_at is null
    ) then
      return jsonb_build_object('status', 'applied');
    end if;
    raise exception 'invalid: document already exists';
  end if;
  insert into public.documents (id, title, allow_copies)
  values (v_id, v_title, v_allow_copies);
  insert into public.access_grants
    (id, resource_type, resource_id, principal_type, principal_id, role, granted_by)
  values (v_grant_id, 'document', v_id, 'user', p_user, 'owner', p_user);
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Changes from the first version:
--   * the mutation_id is claimed before the op runs. A retry that arrives while the
--     original is still running waits on the claim and then returns the stored result,
--     instead of applying the mutation a second time;
--   * transient errors (serialization failure, deadlock, lock timeout) fail the whole
--     call so the client retries it, instead of being stored as a permanent 'invalid';
--   * a batch holds at most 100 mutations (the client sends 50).
create or replace function public.apply_mutations(p_batch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_m jsonb;
  v_mutation_id uuid;
  v_op text;
  v_payload jsonb;
  v_fn regproc;
  v_stored public.applied_mutations;
  v_op_result jsonb;
  v_status text;
  v_reason text;
  v_result jsonb;
  v_results jsonb := '[]'::jsonb;
  v_sqlstate text;
  v_message text;
  v_constraint text;
begin
  if v_user is null then
    raise exception 'forbidden';
  end if;
  if jsonb_typeof(p_batch) is distinct from 'array' or jsonb_array_length(p_batch) > 100 then
    raise exception 'invalid: batch must be an array of at most 100 mutations';
  end if;

  for v_m in select value from jsonb_array_elements(p_batch) loop
    v_op := v_m ->> 'op';
    v_payload := v_m -> 'payload';
    begin
      v_mutation_id := (v_m ->> 'mutation_id')::uuid;
    exception
      when invalid_text_representation then
        v_mutation_id := null;
    end;
    if v_mutation_id is null then
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'mutation_id', v_m -> 'mutation_id', 'status', 'rejected', 'reason', 'invalid',
        'row', null));
      continue;
    end if;

    -- Claim the mutation_id. If another transaction holds an uncommitted claim, this
    -- waits for it; once that commits, nothing is inserted and its result is returned.
    insert into public.applied_mutations (mutation_id, user_id, result)
    values (v_mutation_id, v_user, '{"status": "pending"}'::jsonb)
    on conflict (mutation_id) do nothing;
    if not found then
      select * into v_stored from public.applied_mutations where mutation_id = v_mutation_id;
      if v_stored.user_id = v_user then
        v_result := v_stored.result;
      else
        -- Never someone else's result (R5).
        v_result := jsonb_build_object('mutation_id', v_mutation_id, 'status', 'rejected',
          'reason', 'invalid', 'row', null);
      end if;
      v_results := v_results || jsonb_build_array(v_result);
      continue;
    end if;

    v_status := 'applied';
    v_reason := null;
    select fn into v_fn from public.mutation_ops where op = v_op;
    if v_fn is null or jsonb_typeof(v_payload) is distinct from 'object' then
      v_status := 'rejected';
      v_reason := 'invalid';
    else
      begin
        execute format('select %s($1, $2, $3)', v_fn)
          into v_op_result
          using v_user, v_payload, (v_m ->> 'base_version')::int;
        if v_op_result ->> 'status' is distinct from 'applied' then
          raise exception 'invalid: op returned %', v_op_result;
        end if;
        -- Check the owner rule now, inside this mutation's savepoint.
        set constraints public.access_grants_owner_check, public.documents_owner_check immediate;
        set constraints public.access_grants_owner_check, public.documents_owner_check deferred;
      exception
        when transaction_rollback or lock_not_available then
          raise;  -- transient: fail the call so the client retries the batch
        when unique_violation then
          get stacked diagnostics v_constraint = constraint_name;
          v_status := 'rejected';
          v_reason := case when v_constraint = 'access_grants_one_owner'
                           then 'owner_rule' else 'invalid' end;
        when integrity_constraint_violation or data_exception then
          v_status := 'rejected';
          v_reason := 'invalid';
        when others then
          get stacked diagnostics v_sqlstate = returned_sqlstate, v_message = message_text;
          v_status := 'rejected';
          if v_message like '%must have exactly one owner' then
            v_reason := 'owner_rule';
          elsif v_sqlstate = 'P0001' and split_part(v_message, ':', 1)
                in ('forbidden', 'not_found', 'trashed', 'purged', 'owner_rule', 'invalid') then
            v_reason := split_part(v_message, ':', 1);
          else
            v_reason := 'invalid';
            raise warning 'apply_mutations: % failed: % %', v_op, v_sqlstate, v_message;
          end if;
      end;
    end if;

    v_result := jsonb_build_object('mutation_id', v_mutation_id, 'status', v_status,
      'row', public._mutation_row(v_user, v_op, v_payload));
    if v_reason is not null then
      v_result := v_result || jsonb_build_object('reason', v_reason);
    end if;
    update public.applied_mutations set result = v_result where mutation_id = v_mutation_id;
    v_results := v_results || jsonb_build_array(v_result);
  end loop;

  return v_results;
end;
$$;

-- Changes from the first version:
--   * the last page's cursor is at least the sync clock. The horizon is global, so a user
--     whose own rows are all older than the newest hard-deleted tombstone would otherwise
--     be told to reset on every pull. Safe because the function is stable (one snapshot)
--     and commit order equals change_seq order: every row with a seq up to the clock
--     value read here is visible, and none of them is a candidate for this user;
--   * p_limit is capped at 1000.
create or replace function public.pull_changes(p_cursor bigint, p_limit int default 500)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_limit int := least(p_limit, 1000);
  v_clock bigint := (select seq from public.sync_clock);
  v_upper bigint;
  v_has_more boolean;
  v_cursor bigint;
begin
  if v_user is null then
    raise exception 'forbidden';
  end if;
  if p_cursor is null or p_cursor < 0 or p_limit is null or p_limit < 1 then
    raise exception 'invalid';
  end if;
  if p_cursor > 0 and p_cursor < (select seq from public.sync_horizon) then
    return jsonb_build_object('reset_required', true);
  end if;

  select max(c.seq) into v_upper
  from (
    select seq from public._pull_candidates(v_user, p_cursor)
    order by seq
    limit v_limit
  ) c;
  if v_upper is null then
    return jsonb_build_object('documents', '[]'::jsonb, 'grants', '[]'::jsonb,
      'user_state', '[]'::jsonb, 'profiles', '[]'::jsonb, 'removed', '[]'::jsonb,
      'cursor', greatest(p_cursor, v_clock), 'has_more', false);
  end if;
  v_has_more := exists (
    select 1 from public._pull_candidates(v_user, p_cursor) where seq > v_upper
  );
  v_cursor := case when v_has_more then v_upper else greatest(v_upper, v_clock) end;

  return (
    with page as (
      select kind, key from public._pull_candidates(v_user, p_cursor) where seq <= v_upper
    ),
    -- Rule 2: a live grant that is new or changed brings its whole document along.
    new_access as (
      select g.resource_id from public.access_grants g
      join page on page.kind = 'grant' and page.key = g.id
      where g.principal_type = 'user' and g.principal_id = v_user and g.revoked_at is null
    ),
    docs as (
      select d.* from public.documents d
      where d.id in (select key from page where kind = 'document')
         or d.id in (select resource_id from new_access)
    ),
    grants as (
      select g.* from public.access_grants g
      where g.id in (select key from page where kind = 'grant')
         or (g.resource_type = 'document' and g.resource_id in (select resource_id from new_access))
    ),
    states as (
      select s.* from public.document_user_state s
      where s.user_id = v_user and s.document_id in (select key from page where kind = 'user_state')
    ),
    -- Rule 5: plus the profile of every principal named by a grant in this page.
    profs as (
      select p.* from public.profiles p
      where p.id in (select key from page where kind = 'profile')
         or p.id in (select principal_id from grants where principal_type = 'user')
    ),
    removed as (
      select resource_id as id from grants
      where principal_type = 'user' and principal_id = v_user and revoked_at is not null
      union
      select id from docs where purged_at is not null
    )
    select jsonb_build_object(
      'documents', coalesce((select jsonb_agg(to_jsonb(d)) from docs d), '[]'::jsonb),
      'grants', coalesce((select jsonb_agg(to_jsonb(g)) from grants g), '[]'::jsonb),
      'user_state', coalesce((select jsonb_agg(to_jsonb(s)) from states s), '[]'::jsonb),
      'profiles', coalesce((select jsonb_agg(to_jsonb(p)) from profs p), '[]'::jsonb),
      'removed', coalesce((select jsonb_agg(r.id) from removed r), '[]'::jsonb),
      'cursor', v_cursor,
      'has_more', v_has_more
    )
  );
end;
$$;

-- The email is trimmed before it is matched or stored, and must look like an address.
create or replace function public.create_invite(p_resource_id uuid, p_email extensions.citext, p_role text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
  v_email extensions.citext := btrim(coalesce(p_email::text, ''))::extensions.citext;
  v_matches uuid[];
  v_id uuid;
begin
  perform public._check_sharing_role(p_role);
  if v_email::text !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'invalid';
  end if;
  perform public._m_owned_live_document(v_user, p_resource_id);

  select coalesce(array_agg(p.id), '{}') into v_matches
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.email operator(extensions.=) v_email and u.email_confirmed_at is not null;

  if cardinality(v_matches) > 1 then
    raise exception 'ambiguous_email';
  end if;
  if cardinality(v_matches) = 1 then
    if public.has_role(v_matches[1], 'document', p_resource_id, 'owner') then
      raise exception 'owner_rule';
    end if;
    v_id := public._set_user_grant(p_resource_id, v_matches[1], p_role, v_user, null);
    return jsonb_build_object('kind', 'grant', 'grant_id', v_id);
  end if;

  insert into public.invites as i (resource_type, resource_id, email, role, invited_by)
  values ('document', p_resource_id, v_email, p_role, v_user)
  on conflict (resource_type, resource_id, email) do update
  set role = excluded.role,
      invited_by = excluded.invited_by,
      created_at = now(),
      expires_at = now() + interval '30 days',
      accepted_at = null,
      accepted_by = null,
      revoked_at = null
  returning id into v_id;
  return jsonb_build_object('kind', 'invite', 'invite_id', v_id);
end;
$$;

-- Each invite's document is share-locked too, so a concurrent ownership transfer to this
-- user cannot be overwritten on the strength of a stale role check.
create or replace function public.accept_pending_invites()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
  v_email extensions.citext;
  v_invite public.invites;
  v_count int := 0;
begin
  select email into v_email from auth.users
  where id = v_user and email_confirmed_at is not null;
  if v_email is null then
    return 0;
  end if;
  for v_invite in
    select i.* from public.invites i
    join public.documents d on d.id = i.resource_id
    where i.email operator(extensions.=) v_email and i.accepted_at is null and i.revoked_at is null
      and i.expires_at > now() and d.purged_at is null
    for update of i
    for share of d
  loop
    if not public.has_role(v_user, v_invite.resource_type, v_invite.resource_id, v_invite.role) then
      perform public._set_user_grant(
        v_invite.resource_id, v_user, v_invite.role, v_invite.invited_by, null);
    end if;
    update public.invites set accepted_at = now(), accepted_by = v_user where id = v_invite.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- A share link never changes a direct grant (maintainer decision, 2026-12-02). Before,
-- redeeming raised a direct grant and made it link-sourced, so revoking the link took
-- away the access the owner had given directly. Now a caller with a live direct grant
-- (no source_link_id) just gets the document ID back; the owner raises roles directly.
-- A grant from another link can still be raised, and becomes sourced from this link.
create or replace function public.redeem_share_link(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
  v_link public.share_links;
  v_doc public.documents;
begin
  select * into v_link from public.share_links
  where token_hash = extensions.digest(coalesce(p_token, ''), 'sha256');
  if not found then
    raise exception 'not_found';
  end if;
  select * into v_doc from public.documents where id = v_link.resource_id for share;
  if v_doc.purged_at is not null then
    raise exception 'purged';
  end if;
  if v_doc.deleted_at is not null then
    raise exception 'trashed';
  end if;
  if v_link.revoked_at is not null or v_link.expires_at <= now() then
    raise exception 'not_found';
  end if;
  if exists (
    select 1 from public.access_grants
    where resource_type = 'document' and resource_id = v_doc.id
      and principal_type = 'user' and principal_id = v_user
      and revoked_at is null and source_link_id is null
  ) then
    return v_doc.id;
  end if;
  if not public.has_role(v_user, 'document', v_doc.id, v_link.role) then
    perform public._set_user_grant(v_doc.id, v_user, v_link.role, v_link.created_by, v_link.id);
  end if;
  return v_doc.id;
end;
$$;
