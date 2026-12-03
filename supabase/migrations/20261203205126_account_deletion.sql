-- Account deletion (spec §2 "Account deletion", §8): a read-only preview of what deleting
-- an account would do, and the cleanup that does it. The cleanup runs in the same
-- transaction as the deletion of the Auth user (wired up by a later migration), so it
-- either all happens or none of it does.

-- Shared (spec §2): the document is live and a principal other than p_owner holds a live
-- grant on it. Pending invites, unredeemed share links and trashed documents never count.
-- The one definition, used by both the preview and the cleanup.
create function public._is_shared_document(p_document_id uuid, p_owner uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.documents d
    join public.access_grants g on g.resource_type = 'document' and g.resource_id = d.id
    where d.id = p_document_id
      and d.deleted_at is null and d.purged_at is null
      and g.revoked_at is null
      and not (g.principal_type = 'user' and g.principal_id = p_owner)
  );
$$;

-- What deleting p_user's account would do. blocking: owned shared documents, which refuse
-- the deletion. to_purge: every other non-purged owned document, trashed ones included.
-- invites / share_links: the live ones on to_purge documents, which purging revokes.
-- Documents are ordered by title, id; invites and links by their document, then id.
create function public._account_deletion_preview(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with owned as (
    select d.id, d.title, d.deleted_at, public._is_shared_document(d.id, p_user) as shared
    from public.access_grants g
    join public.documents d on d.id = g.resource_id
    where g.resource_type = 'document' and g.principal_type = 'user'
      and g.principal_id = p_user and g.revoked_at is null
      and d.purged_at is null
      and public.has_role(p_user, 'document', d.id, 'owner')
  )
  select jsonb_build_object(
    'blocking', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title) order by o.title, o.id)
      from owned o where o.shared
    ), '[]'::jsonb),
    'to_purge', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'deleted_at', o.deleted_at)
                       order by o.title, o.id)
      from owned o where not o.shared
    ), '[]'::jsonb),
    'invites', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'resource_id', i.resource_id,
                                          'email', i.email, 'role', i.role)
                       order by o.title, o.id, i.id)
      from owned o
      join public.invites i on i.resource_type = 'document' and i.resource_id = o.id
      where not o.shared and i.accepted_at is null and i.revoked_at is null
    ), '[]'::jsonb),
    'share_links', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'resource_id', l.resource_id, 'role', l.role)
                       order by o.title, o.id, l.id)
      from owned o
      join public.share_links l on l.resource_type = 'document' and l.resource_id = o.id
      where not o.shared and l.revoked_at is null
    ), '[]'::jsonb)
  );
$$;

-- The signed-in caller's own preview.
create function public.account_deletion_preview()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select public._account_deletion_preview(public._require_user());
$$;

-- Deletes p_user's account data, or raises account_has_shared_documents and changes
-- nothing. A missing or already tombstoned profile is a no-op, so a retry is harmless.
--
-- Concurrency: the owned documents are locked in one statement and checked for sharing
-- in a later one. Every path that adds a grant locks the document first (grant.set via
-- _m_owned_live_document, redeem_share_link and accept_pending_invites with for share),
-- so a grant being added while this waits on the lock is committed before the lock is
-- granted, and the later statement's fresh read-committed snapshot sees it.
create function public.delete_account_data(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted_at timestamptz;
  v_owned uuid[];
  v_doc uuid;
begin
  -- No key update: a grant inserted with granted_by = p_user holds a key-share lock on
  -- the profile, which must not block this.
  select deleted_at into v_deleted_at from public.profiles where id = p_user
  for no key update;
  if not found or v_deleted_at is not null then
    return;
  end if;

  -- Lock the owned documents, in id order.
  v_owned := array(
    select d.id from public.documents d
    where d.purged_at is null
      and d.id in (
        select g.resource_id from public.access_grants g
        where g.resource_type = 'document' and g.principal_type = 'user'
          and g.principal_id = p_user and g.revoked_at is null
          and public.has_role(p_user, 'document', g.resource_id, 'owner')
      )
    order by d.id
    for update
  );

  -- A later statement, so a fresh snapshot: it sees grants committed while we waited.
  if exists (
    select 1 from unnest(v_owned) as o(id) where public._is_shared_document(o.id, p_user)
  ) then
    raise exception 'account_has_shared_documents';
  end if;

  foreach v_doc in array v_owned loop
    perform public.purge_document(v_doc);
  end loop;

  for v_doc in
    select g.resource_id from public.access_grants g
    where g.resource_type = 'document' and g.principal_type = 'user'
      and g.principal_id = p_user and g.revoked_at is null
    order by g.resource_id
  loop
    perform public._revoke_user_grant(v_doc, p_user);
  end loop;

  delete from public.document_user_state where user_id = p_user;

  update public.profiles
  set deleted_at = now(), display_name = 'Deleted user', avatar_url = null, email = null,
      updated_at = now()
  where id = p_user;
end;
$$;

-- Privileges ---------------------------------------------------------------------------
-- The preview is for the signed-in user; the rest is server-only.

revoke execute on function
  public._is_shared_document(uuid, uuid),
  public._account_deletion_preview(uuid),
  public.account_deletion_preview(),
  public.delete_account_data(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public._account_deletion_preview(uuid) to service_role;
grant execute on function public.account_deletion_preview() to authenticated;
