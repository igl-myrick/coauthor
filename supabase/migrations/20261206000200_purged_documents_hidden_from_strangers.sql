-- A purged document is not_found to a caller who never had a grant on it, as a missing
-- one is (maintainer decision, 2026-12-04). Its owner and former collaborators still get
-- purged: they may hold it locally and must learn to clear it.

-- Raises the reason for a purged document: purged to a user who ever held a grant on it
-- (purge revokes every grant, so "ever" means live or revoked), not_found to anyone else.
-- Only user principals exist in V1; V2 groups and projects would extend "ever held".
create function public._m_raise_purged(p_document_id uuid, p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.access_grants
    where resource_type = 'document' and resource_id = p_document_id
      and principal_type = 'user' and principal_id = p_user
  ) then
    raise exception 'purged';
  end if;
  raise exception 'not_found';
end;
$$;

-- The document, locked for update. Rejects missing (not_found) and purged ones. Every
-- caller (the apply_mutations ops, and create_invite and create_share_link through
-- _m_owned_live_document) runs as the signed-in user, so the caller is auth.uid().
create or replace function public._m_document_for_update(p_id uuid)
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
    perform public._m_raise_purged(p_id, auth.uid());
  end if;
  return v_doc;
end;
$$;

-- Personal state needs a live grant on a live (not trashed, not purged) document.
create or replace function public._m_require_state_access(p_user uuid, p_document_id uuid)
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
    perform public._m_raise_purged(p_document_id, p_user);
  end if;
  if not public.has_role(p_user, 'document', p_document_id, 'viewer') then
    raise exception 'forbidden';
  end if;
  if v_doc.deleted_at is not null then
    raise exception 'trashed';
  end if;
end;
$$;
