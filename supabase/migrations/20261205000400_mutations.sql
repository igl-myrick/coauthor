-- Push: apply_mutations, a thin dispatcher over one function per mutation op, the ops
-- themselves (documents, personal state, sharing), and purge (spec §2, §4.4 owner rule,
-- §4.9, §6.2, §6.3, §6.6).
--
-- Op contract: public._m_<op>(p_user uuid, p_payload jsonb, p_base_version int) returns
-- jsonb. An op returns {"status": "applied"} or rejects by raising a reason code
-- ('forbidden', 'not_found', 'trashed', 'purged', 'owner_rule', 'invalid', optionally
-- followed by ': detail'). Raising rolls back the op's own writes. The dispatcher adds
-- mutation_id and the current row (public._mutation_row), so no op has to. Ops are
-- registered in public.mutation_ops.

-- Tables -------------------------------------------------------------------------------

create table public.applied_mutations (
  mutation_id uuid primary key,
  user_id     uuid not null,
  applied_at  timestamptz not null default now(),
  result      jsonb not null                       -- the result returned to the client
);
create index on public.applied_mutations (applied_at);

create table public.mutation_ops (
  op text primary key,                              -- e.g. 'document.update'
  fn regproc not null
);

alter table public.applied_mutations enable row level security;
alter table public.mutation_ops enable row level security;
revoke all on public.applied_mutations, public.mutation_ops from anon, authenticated;

-- Payload helpers (each raises 'invalid' on a bad value) ----------------------------------

create function public._m_uuid(p_payload jsonb, p_key text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  if jsonb_typeof(p_payload -> p_key) is distinct from 'string' then
    raise exception 'invalid: % must be a uuid', p_key;
  end if;
  return (p_payload ->> p_key)::uuid;
exception
  when invalid_text_representation then
    raise exception 'invalid: % must be a uuid', p_key;
end;
$$;

-- A string, or p_default when the key is absent. Null and other types are invalid.
create function public._m_text(p_payload jsonb, p_key text, p_default text default null)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if not p_payload ? p_key then
    return p_default;
  end if;
  if jsonb_typeof(p_payload -> p_key) <> 'string' then
    raise exception 'invalid: % must be a string', p_key;
  end if;
  return p_payload ->> p_key;
end;
$$;

-- A boolean, or p_default when the key is absent.
create function public._m_bool(p_payload jsonb, p_key text, p_default boolean default null)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if not p_payload ? p_key then
    return p_default;
  end if;
  if jsonb_typeof(p_payload -> p_key) <> 'boolean' then
    raise exception 'invalid: % must be a boolean', p_key;
  end if;
  return (p_payload -> p_key)::boolean;
end;
$$;

-- An ISO timestamp string, or null when the key is absent. A non-finite timestamp
-- ('infinity') is invalid: it would pin last_opened_at or *_changed_at forever.
create function public._m_timestamptz(p_payload jsonb, p_key text)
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

-- Document guards ----------------------------------------------------------------------

-- The document, locked for update. Rejects missing ('not_found') and purged ones.
create function public._m_document_for_update(p_id uuid)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc public.documents;
begin
  select * into v_doc from public.documents where id = p_id for update;
  if not found then
    raise exception 'not_found';
  end if;
  if v_doc.purged_at is not null then
    raise exception 'purged';
  end if;
  return v_doc;
end;
$$;

-- Personal state needs a live grant on a live (not trashed, not purged) document.
create function public._m_require_state_access(p_user uuid, p_document_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc public.documents;
begin
  select * into v_doc from public.documents where id = p_document_id;
  if not found then
    raise exception 'not_found';
  end if;
  if v_doc.purged_at is not null then
    raise exception 'purged';
  end if;
  if not public.has_role(p_user, 'document', p_document_id, 'viewer') then
    raise exception 'forbidden';
  end if;
  if v_doc.deleted_at is not null then
    raise exception 'trashed';
  end if;
end;
$$;

-- The document must be live and the caller its owner. Returns the document, locked.
create function public._m_owned_live_document(p_user uuid, p_id uuid)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc public.documents := public._m_document_for_update(p_id);
begin
  if not public.has_role(p_user, 'document', p_id, 'owner') then
    raise exception 'forbidden';
  end if;
  if v_doc.deleted_at is not null then
    raise exception 'trashed';
  end if;
  return v_doc;
end;
$$;

-- The row a result carries: the current server row for the op's entity, or null when
-- the caller can no longer see it. Rows written in this transaction have
-- change_seq = null, because stamping happens at commit (R12).
create function public._mutation_row(p_user uuid, p_op text, p_payload jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_doc uuid;
  v_principal uuid;
  v_row jsonb;
begin
  case split_part(p_op, '.', 1)
    when 'document' then
      v_doc := (p_payload ->> 'id')::uuid;
      if public.has_role(p_user, 'document', v_doc, 'viewer') then
        select to_jsonb(d) into v_row from public.documents d where d.id = v_doc;
      end if;
    when 'userState' then
      select to_jsonb(s) into v_row from public.document_user_state s
      where s.user_id = p_user and s.document_id = (p_payload ->> 'documentId')::uuid;
    when 'grant' then
      v_doc := (p_payload ->> 'resourceId')::uuid;
      v_principal := case p_op
        when 'grant.transferOwnership' then (p_payload ->> 'toPrincipalId')::uuid
        when 'grant.leave' then p_user
        else (p_payload ->> 'principalId')::uuid
      end;
      select to_jsonb(g) into v_row from public.access_grants g
      where g.resource_type = 'document' and g.resource_id = v_doc
        and g.principal_type = 'user' and g.principal_id = v_principal
        and (g.principal_id = p_user or public.has_role(p_user, 'document', v_doc, 'viewer'));
    else
      v_row := null;
  end case;
  return v_row;
exception
  when invalid_text_representation then
    return null;
end;
$$;

-- Document ops -------------------------------------------------------------------------

-- Any signed-in user. Inserts the document, then the caller's owner grant (the owner
-- rule is checked at commit). A replay whose applied_mutations row was pruned finds its
-- own document and owner grant and is applied again without writing; the replay check
-- asks has_role rather than comparing the role name (no code computes a role except
-- effective_role).
create function public._m_document_create(p_user uuid, p_payload jsonb, p_base_version int)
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

-- Title: editor and above. allowCopies: owner. Per-field last-write-wins in server-apply
-- order; a stale baseVersion alone never rejects (spec §6.3).
create function public._m_document_update(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := public._m_uuid(p_payload, 'id');
  v_patch jsonb := p_payload -> 'patch';
  v_doc public.documents;
begin
  if jsonb_typeof(v_patch) is distinct from 'object' or v_patch = '{}'::jsonb
     or exists (select 1 from jsonb_object_keys(v_patch) k where k not in ('title', 'allowCopies')) then
    raise exception 'invalid: patch must set title and/or allowCopies';
  end if;
  v_doc := public._m_document_for_update(v_id);
  if v_patch ? 'title' and not public.has_role(p_user, 'document', v_id, 'editor') then
    raise exception 'forbidden';
  end if;
  if v_patch ? 'allowCopies' and not public.has_role(p_user, 'document', v_id, 'owner') then
    raise exception 'forbidden';
  end if;
  if v_doc.deleted_at is not null then
    raise exception 'trashed';
  end if;
  update public.documents
  set title = public._m_text(v_patch, 'title', v_doc.title),
      allow_copies = public._m_bool(v_patch, 'allowCopies', v_doc.allow_copies),
      version = version + 1,
      updated_at = now()
  where id = v_id;
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Owner only. Trashing an already trashed document is rejected 'trashed'.
create function public._m_document_trash(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := public._m_uuid(p_payload, 'id');
  v_doc public.documents := public._m_document_for_update(v_id);
begin
  if not public.has_role(p_user, 'document', v_id, 'owner') then
    raise exception 'forbidden';
  end if;
  if v_doc.deleted_at is not null then
    raise exception 'trashed';
  end if;
  update public.documents
  set deleted_at = now(), deleted_by = p_user, version = version + 1, updated_at = now()
  where id = v_id;
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Owner only. Restoring a document that is not trashed changes nothing.
create function public._m_document_restore(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := public._m_uuid(p_payload, 'id');
  v_doc public.documents := public._m_document_for_update(v_id);
begin
  if not public.has_role(p_user, 'document', v_id, 'owner') then
    raise exception 'forbidden';
  end if;
  if v_doc.deleted_at is not null then
    update public.documents
    set deleted_at = null, deleted_by = null, version = version + 1, updated_at = now()
    where id = v_id;
  end if;
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Permanently destroys a document, leaving a tombstone. Shared by the owner's "Delete
-- forever", the daily expired-trash job and account deletion. Order matters: purged_at
-- first, so the owner rule no longer applies when the grants are revoked. Also revokes the
-- document's share links and invites. Does not bump the document's version (a tombstone is
-- not a metadata edit). Every touched row gets this transaction's change_seq from the
-- commit-time stamp. Purging twice is a no-op.
create function public.purge_document(p_document_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.documents
  set purged_at = now(), title = '', updated_at = now()
  where id = p_document_id and purged_at is null;
  if not found then
    return;
  end if;
  delete from public.document_content where document_id = p_document_id;
  update public.access_grants
  set revoked_at = now(), version = version + 1, updated_at = now()
  where resource_type = 'document' and resource_id = p_document_id and revoked_at is null;
  delete from public.document_user_state where document_id = p_document_id;
  update public.share_links set revoked_at = now()
  where resource_type = 'document' and resource_id = p_document_id and revoked_at is null;
  update public.invites set revoked_at = now()
  where resource_type = 'document' and resource_id = p_document_id and revoked_at is null;
end;
$$;

-- Owner only, and only from Trash.
create function public._m_document_purge(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := public._m_uuid(p_payload, 'id');
  v_doc public.documents := public._m_document_for_update(v_id);
begin
  if not public.has_role(p_user, 'document', v_id, 'owner') then
    raise exception 'forbidden';
  end if;
  if v_doc.deleted_at is null then
    raise exception 'invalid: not trashed';
  end if;
  update public.documents set version = version + 1, updated_at = now() where id = v_id;
  perform public.purge_document(v_id);
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Personal-state ops -------------------------------------------------------------------

-- Starred and archived each take the value whose *_changed_at is newer (spec §4.5), so
-- a device returning with old values never overwrites newer ones.
create function public._m_user_state_set(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc uuid := public._m_uuid(p_payload, 'documentId');
  v_starred boolean := public._m_bool(p_payload, 'starred');
  v_starred_at timestamptz := public._m_timestamptz(p_payload, 'starredChangedAt');
  v_archived boolean := public._m_bool(p_payload, 'archived');
  v_archived_at timestamptz := public._m_timestamptz(p_payload, 'archivedChangedAt');
begin
  if (v_starred is null) <> (v_starred_at is null)
     or (v_archived is null) <> (v_archived_at is null)
     or (v_starred is null and v_archived is null) then
    raise exception 'invalid: each of starred/archived needs its *ChangedAt';
  end if;
  perform public._m_require_state_access(p_user, v_doc);
  insert into public.document_user_state as s
    (user_id, document_id, starred, starred_changed_at, archived, archived_changed_at)
  values
    (p_user, v_doc, coalesce(v_starred, false), v_starred_at,
     coalesce(v_archived, false), v_archived_at)
  on conflict (user_id, document_id) do update
  set starred = case
        when excluded.starred_changed_at > coalesce(s.starred_changed_at, '-infinity')
        then excluded.starred else s.starred end,
      starred_changed_at = greatest(s.starred_changed_at, excluded.starred_changed_at),
      archived = case
        when excluded.archived_changed_at > coalesce(s.archived_changed_at, '-infinity')
        then excluded.archived else s.archived end,
      archived_changed_at = greatest(s.archived_changed_at, excluded.archived_changed_at);
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Recent: last_opened_at only ever moves forward.
create function public._m_user_state_touch(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc uuid := public._m_uuid(p_payload, 'documentId');
  v_opened timestamptz := public._m_timestamptz(p_payload, 'openedAt');
begin
  if v_opened is null then
    raise exception 'invalid: openedAt is required';
  end if;
  perform public._m_require_state_access(p_user, v_doc);
  insert into public.document_user_state as s (user_id, document_id, last_opened_at)
  values (p_user, v_doc, v_opened)
  on conflict (user_id, document_id) do update
  set last_opened_at = greatest(s.last_opened_at, excluded.last_opened_at);
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Sharing ops --------------------------------------------------------------------------

-- Owner only. Upserts by (resource, principal): a revoked row is revived with its
-- server ID kept, and a link-sourced grant becomes a direct one. Never the owner role,
-- never on the owner's own grant (that changes only by transfer), and never to a
-- tombstoned profile.
create function public._m_grant_set(p_user uuid, p_payload jsonb, p_base_version int)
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

-- Ends one user's access: revokes the grant and deletes their personal state for the
-- document. Shared by revoke, leave, share-link revocation and account deletion.
-- Revoking an already revoked grant is a no-op.
create function public._revoke_user_grant(p_document_id uuid, p_principal uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.access_grants
  set revoked_at = now(), version = version + 1, updated_at = now()
  where resource_type = 'document' and resource_id = p_document_id
    and principal_type = 'user' and principal_id = p_principal
    and revoked_at is null;
  delete from public.document_user_state
  where document_id = p_document_id and user_id = p_principal;
end;
$$;

-- Owner only; never the owner's own grant.
create function public._m_grant_revoke(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc uuid := public._m_uuid(p_payload, 'resourceId');
  v_principal uuid := public._m_uuid(p_payload, 'principalId');
begin
  perform public._m_owned_live_document(p_user, v_doc);
  if public.has_role(v_principal, 'document', v_doc, 'owner') then
    raise exception 'owner_rule: the owner cannot be revoked';
  end if;
  if not exists (
    select 1 from public.access_grants
    where resource_type = 'document' and resource_id = v_doc
      and principal_type = 'user' and principal_id = v_principal
  ) then
    raise exception 'not_found';
  end if;
  perform public._revoke_user_grant(v_doc, v_principal);
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Any collaborator except the owner, who must transfer first. Leaving again is a no-op.
create function public._m_grant_leave(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc uuid := public._m_uuid(p_payload, 'resourceId');
  v_document public.documents := public._m_document_for_update(v_doc);
begin
  if public.has_role(p_user, 'document', v_doc, 'owner') then
    raise exception 'owner_rule: the owner cannot leave without transferring';
  end if;
  if not exists (
    select 1 from public.access_grants
    where resource_type = 'document' and resource_id = v_doc
      and principal_type = 'user' and principal_id = p_user
  ) then
    raise exception 'forbidden';
  end if;
  if v_document.deleted_at is not null then
    raise exception 'trashed';
  end if;
  perform public._revoke_user_grant(v_doc, p_user);
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Owner only, to an existing live collaborator, on a live document. Takes effect
-- immediately. Demotes before it promotes, because access_grants_one_owner cannot be
-- deferred.
create function public._m_grant_transfer_ownership(p_user uuid, p_payload jsonb, p_base_version int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc uuid := public._m_uuid(p_payload, 'resourceId');
  v_target uuid := public._m_uuid(p_payload, 'toPrincipalId');
begin
  perform public._m_owned_live_document(p_user, v_doc);
  if v_target = p_user or not public.has_role(v_target, 'document', v_doc, 'viewer') then
    raise exception 'invalid: the new owner must be a current collaborator';
  end if;
  update public.access_grants
  set role = 'editor', version = version + 1, updated_at = now()
  where resource_type = 'document' and resource_id = v_doc
    and principal_type = 'user' and principal_id = p_user and revoked_at is null;
  update public.access_grants
  set role = 'owner', source_link_id = null, version = version + 1, updated_at = now()
  where resource_type = 'document' and resource_id = v_doc
    and principal_type = 'user' and principal_id = v_target and revoked_at is null;
  return jsonb_build_object('status', 'applied');
end;
$$;

insert into public.mutation_ops (op, fn) values
  ('document.create', 'public._m_document_create'),
  ('document.update', 'public._m_document_update'),
  ('document.trash', 'public._m_document_trash'),
  ('document.restore', 'public._m_document_restore'),
  ('document.purge', 'public._m_document_purge'),
  ('userState.set', 'public._m_user_state_set'),
  ('userState.touch', 'public._m_user_state_touch'),
  ('grant.set', 'public._m_grant_set'),
  ('grant.revoke', 'public._m_grant_revoke'),
  ('grant.leave', 'public._m_grant_leave'),
  ('grant.transferOwnership', 'public._m_grant_transfer_ownership');

-- Dispatcher ---------------------------------------------------------------------------

-- Applies a batch of outbox mutations in order, in the caller's one transaction. Each
-- mutation runs in its own savepoint (the inner block), and the owner rule is checked
-- right after it, so a rejected mutation never aborts the batch. Every result carries
-- the current row (change_seq is null for rows written here: it is stamped at commit).
-- Input:  [{ mutation_id, op, payload, base_version }], at most 100 (the client sends 50)
-- Output: [{ mutation_id, status: 'applied' | 'rejected', reason?, row }], same order.
--
-- The caller comes from _require_user, so a missing or tombstoned profile is refused.
-- Each mutation_id is claimed before its op runs: a retry that arrives while the original
-- is still running waits on the claim and then returns the stored result, instead of
-- applying the mutation a second time. Transient errors (serialization failure, deadlock,
-- lock timeout) fail the whole call so the client retries it, instead of being stored as
-- a permanent 'invalid'.
create function public.apply_mutations(p_batch jsonb)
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

-- Privileges ---------------------------------------------------------------------------

grant execute on function public.apply_mutations(jsonb) to authenticated;
grant execute on function public.purge_document(uuid) to service_role;
