-- One function gives a user a role on a document, and share links stop telling a holder
-- of a dead link what happened to the document.

-- Grants ------------------------------------------------------------------------------

-- Gives a user a role on a document: creates the grant (with p_id, or a new ID), or
-- revives and resets their existing row, keeping its ID. Returns the grant ID. Every path
-- that grants a role (grant.set, create_invite, accept_pending_invites,
-- redeem_share_link) comes through here, so the rules below hold for all of them:
--
-- - never the owner role, and never the owner's own grant (that changes only by
--   transfer);
-- - never to a tombstoned profile. The grantee's profile is read with for key share, so a
--   grant to a user whose account deletion is running (delete_account_data holds the
--   profile for update) waits, re-reads the committed tombstone and is refused, rather
--   than leaving the tombstone a live grant after the deletion revoked the others.
--
-- Lock order: the caller's profile (_require_user), the document (the caller's check),
-- then the grantee's profile. The deletion never locks a document the grantee does not
-- own, so this cannot form a cycle with it. Callers check that the document is live and
-- whether this would lower a role.
drop function public._set_user_grant(uuid, uuid, text, uuid, uuid);

create function public._set_user_grant(
  p_document_id uuid,
  p_principal uuid,
  p_role text,
  p_granted_by uuid,
  p_source_link_id uuid,
  p_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform public._check_sharing_role(p_role);
  if public.has_role(p_principal, 'document', p_document_id, 'owner') then
    raise exception 'owner_rule: the owner''s grant changes only by transfer';
  end if;
  perform 1 from public.profiles where id = p_principal and deleted_at is null
  for key share;
  if not found then
    raise exception 'invalid: no such user';
  end if;
  insert into public.access_grants as g
    (id, resource_type, resource_id, principal_type, principal_id, role, source_link_id, granted_by)
  values
    (coalesce(p_id, public._uuidv7()), 'document', p_document_id, 'user', p_principal, p_role,
     p_source_link_id, p_granted_by)
  on conflict (resource_type, resource_id, principal_type, principal_id) do update
  set role = excluded.role,
      revoked_at = null,
      source_link_id = excluded.source_link_id,
      granted_by = excluded.granted_by,
      version = g.version + 1,
      updated_at = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- Owner only, on a live document. The grant takes the client's ID unless it revives a
-- revoked row, which keeps its server ID; a link-sourced grant becomes a direct one.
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
  perform public._set_user_grant(v_doc, v_principal, v_role, p_user, null, v_id);
  return jsonb_build_object('status', 'applied');
end;
$$;

-- Share links --------------------------------------------------------------------------

-- Any signed-in user. Gives the caller the link's role (creating or reviving their grant,
-- or raising a lower role, never lowering one), sourced from the link. Returns the
-- document ID; the client then pulls.
--
-- A revoked or expired link is not_found before anything about its document is read, so a
-- dead link says nothing about whether the document was trashed or purged. Purge revokes
-- a document's links, so purged is reported only when a purge commits between reading the
-- link and locking the document.
--
-- Lock order: the caller's profile, the document, then the link. revoke_share_link locks
-- only the link (and then the grants it sourced), and purge locks the document before its
-- links, so neither can form a cycle with this.
--
-- A share link never changes a direct grant (maintainer decision, 2026-12-02): a caller
-- with a live direct grant (no source_link_id) just gets the document ID back, and the
-- owner raises roles directly. So revoking a link never takes away access the owner gave
-- directly. A grant from another link can still be raised, and becomes sourced from this
-- link.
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
  if not found or v_link.revoked_at is not null or v_link.expires_at <= now() then
    raise exception 'not_found';
  end if;
  select * into v_doc from public.documents where id = v_link.resource_id for share;
  -- Read again, locked: a revocation that committed since the first read is seen here,
  -- and one that starts now waits for this grant and then revokes it with the others.
  -- The link is locked after the document because purge locks them in that order.
  select * into v_link from public.share_links where id = v_link.id for share;
  if not found or (v_link.revoked_at is not null and v_doc.purged_at is null) then
    raise exception 'not_found';
  end if;
  if v_doc.purged_at is not null then
    raise exception 'purged';
  end if;
  if v_doc.deleted_at is not null then
    raise exception 'trashed';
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
