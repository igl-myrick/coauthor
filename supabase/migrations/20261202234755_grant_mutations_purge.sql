-- Sharing ops (grant.set / revoke / leave / transferOwnership) and purge (spec §2,
-- §4.4 owner rule, §6.2, §6.6). Ops follow the contract in the apply_mutations migration.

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

-- Owner only. Upserts by (resource, principal): a revoked row is revived with its
-- server ID kept, and a link-sourced grant becomes a direct one. Never the owner role,
-- and never on the owner's own grant (that changes only by transfer).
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
  if not exists (select 1 from public.profiles where id = v_principal) then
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
-- document. Shared by revoke and leave. Revoking an already revoked grant is a no-op.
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

-- Permanently destroys a document, leaving a tombstone. Shared by the owner's
-- "Delete forever" and the daily expired-trash job. Order matters: purged_at first, so
-- the owner rule no longer applies when the grants are revoked. Does not bump the
-- document's version (a tombstone is not a metadata edit). Every touched row gets this
-- transaction's change_seq from the commit-time stamp. Purging twice is a no-op.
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
  -- Share links and invites arrive in a later migration, which replaces this guard.
  if to_regclass('public.share_links') is not null then
    execute 'update public.share_links set revoked_at = now()
             where resource_type = ''document'' and resource_id = $1 and revoked_at is null'
      using p_document_id;
  end if;
  if to_regclass('public.invites') is not null then
    execute 'update public.invites set revoked_at = now()
             where resource_type = ''document'' and resource_id = $1 and revoked_at is null'
      using p_document_id;
  end if;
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

insert into public.mutation_ops (op, fn) values
  ('grant.set', 'public._m_grant_set'),
  ('grant.revoke', 'public._m_grant_revoke'),
  ('grant.leave', 'public._m_grant_leave'),
  ('grant.transferOwnership', 'public._m_grant_transfer_ownership'),
  ('document.purge', 'public._m_document_purge');

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.purge_document(uuid) to service_role;
grant execute on function public.apply_mutations(jsonb) to authenticated;
