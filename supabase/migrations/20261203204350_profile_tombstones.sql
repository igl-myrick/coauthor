-- Profile tombstones (account deletion, spec §4.2): a deleted account keeps its profile
-- row so grants, comments and history still resolve a name. The row is anonymised and
-- stamped deleted_at; the Auth user is deleted, so the foreign key to auth.users goes.
-- Earlier migrations are never edited; the functions they created are replaced here.

alter table public.profiles
  drop constraint profiles_id_fkey,
  alter column email drop not null,
  add column deleted_at timestamptz,
  add constraint profiles_email_unless_deleted check (deleted_at is not null or email is not null);

-- The signed-in caller, or 'forbidden'. A caller without a profile, or with a tombstoned
-- one, is refused: a deleted account may still hold a valid JWT until it expires.
create or replace function public._require_user()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles where id = auth.uid() and deleted_at is null
  ) then
    raise exception 'forbidden';
  end if;
  return auth.uid();
end;
$$;

-- Changes from the previous version: the caller comes from _require_user (a missing or
-- tombstoned profile is refused). Earlier changes:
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
  v_user uuid := public._require_user();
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
-- Changes from the previous version: the caller comes from _require_user (a missing or
-- tombstoned profile is refused). Earlier changes:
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
  v_user uuid := public._require_user();
  v_limit int := least(p_limit, 1000);
  v_clock bigint := (select seq from public.sync_clock);
  v_upper bigint;
  v_has_more boolean;
  v_cursor bigint;
begin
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

-- A grant cannot be given to a tombstoned profile.
create or replace function public._m_grant_set(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := public._m_uuid(p_payload, 'id');
  v_doc uuid := public._m_uuid(p_payload, 'resourceId');
  v_principal uuid := public._m_uuid(p_payload, 'principalId');
  v_role text := public._m_text(p_payload, 'role');
begin
  if v_role = 'owner' then
    raise exception 'owner_rule: use grant.transferOwnership';
  end if;
  if v_role is null or v_role not in ('viewer', 'commenter', 'editor')
     or not public._is_uuidv7(v_id) then
    raise exception 'invalid: role must be viewer, commenter or editor';
  end if;
  perform public._m_owned_live_document(p_user, v_doc);
  if public.has_role(v_principal, 'document', v_doc, 'owner') then
    raise exception 'owner_rule: the owner''s grant changes only by transfer';
  end if;
  -- Key share, so a grant to a user whose account deletion is running (which holds their
  -- profile for update) waits, re-reads the committed tombstone and is refused, rather
  -- than leaving the tombstone a live grant after the deletion revoked the others. Lock
  -- order: the caller's profile, the document, then the grantee's profile; the deletion
  -- never locks a document the grantee does not own, so this cannot form a cycle with it.
  perform 1 from public.profiles where id = v_principal and deleted_at is null
  for key share;
  if not found then
    raise exception 'invalid: no such user';
  end if;
  insert into public.access_grants as g
    (id, resource_type, resource_id, principal_type, principal_id, role, granted_by)
  values (v_id, 'document', v_doc, 'user', v_principal, v_role, p_user)
  on conflict (resource_type, resource_id, principal_type, principal_id) do update
  set role = excluded.role,
      revoked_at = null,
      source_link_id = null,
      granted_by = excluded.granted_by,
      version = g.version + 1,
      updated_at = now();
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Sharing search never returns a tombstone.
create or replace function public.search_profiles(p_query text)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
  v_query text := btrim(coalesce(p_query, ''));
  v_pattern text;
begin
  if v_query = '' then
    return;
  end if;
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return query
    select jsonb_build_object('id', p.id, 'display_name', p.display_name,
                              'email', p.email, 'avatar_url', p.avatar_url)
    from public.profiles p
    where p.id <> v_user
      and p.deleted_at is null
      and (p.email operator(extensions.=) v_query::extensions.citext
           or (private.shares_document_with(p.id)
               and (p.display_name ilike v_pattern or p.email::text ilike v_pattern)))
    order by (p.email operator(extensions.=) v_query::extensions.citext) desc, p.display_name, p.id
    limit 10;
end;
$$;
