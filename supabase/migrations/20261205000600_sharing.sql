-- Sharing beyond direct grants: invites, share links, profile search, and copy
-- authorization, all online-only RPCs (spec §4.7, §4.8, §7.3, §8).
--
-- Error convention: these RPCs raise errcode P0001 with the message set to one reason
-- code: forbidden, not_found, trashed, purged, owner_rule, invalid, ambiguous_email.
-- citext comparisons name operator(extensions.=): with search_path = '' a bare = between
-- two citext values resolves to case-sensitive text equality.

-- Tables -------------------------------------------------------------------------------

create table public.invites (
  id            uuid primary key default gen_random_uuid(),  -- not synced
  resource_type text not null check (resource_type in ('document')),
  resource_id   uuid not null,
  email         extensions.citext not null,
  role          text not null check (role in ('viewer', 'commenter', 'editor')),  -- never owner
  invited_by    uuid not null references public.profiles (id),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '30 days',
  accepted_at   timestamptz,
  accepted_by   uuid references public.profiles (id),
  revoked_at    timestamptz,
  unique (resource_type, resource_id, email)
);
create index on public.invites (email) where accepted_at is null and revoked_at is null;

create table public.share_links (
  id            uuid primary key default gen_random_uuid(),  -- not synced
  resource_type text not null check (resource_type in ('document')),
  resource_id   uuid not null,
  token_hash    bytea not null unique,     -- sha256 of a random 32-byte token; raw token shown once
  role          text not null check (role in ('viewer', 'commenter', 'editor')),  -- never owner
  created_by    uuid not null references public.profiles (id),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz,
  revoked_at    timestamptz
);
create index on public.share_links (resource_type, resource_id);

alter table public.access_grants
  add constraint access_grants_source_link_id_fkey
  foreign key (source_link_id) references public.share_links (id);
create index on public.access_grants (source_link_id) where source_link_id is not null;

-- RLS: the resource's owner may read its invites and links (spec §4.11) -------------------

create function private.is_resource_owner(p_resource_type text, p_resource_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_role((select auth.uid()), p_resource_type, p_resource_id, 'owner');
$$;

alter table public.invites enable row level security;
alter table public.share_links enable row level security;

create policy invites_select on public.invites
  for select to authenticated
  using (private.is_resource_owner(resource_type, resource_id));
create policy share_links_select on public.share_links
  for select to authenticated
  using (private.is_resource_owner(resource_type, resource_id));

revoke all on public.invites, public.share_links from anon, authenticated;
grant select on public.invites to authenticated;
-- Every column except token_hash (R9).
grant select (id, resource_type, resource_id, role, created_by, created_at, expires_at, revoked_at)
  on public.share_links to authenticated;

-- Helpers ------------------------------------------------------------------------------

-- The document (any state but missing), when the caller owns it. For managing invites
-- and links, which the owner may still tidy up on a trashed document.
create function public._owned_document(p_user uuid, p_id uuid)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc public.documents;
begin
  select * into v_doc from public.documents where id = p_id;
  if not found then
    raise exception 'not_found';
  end if;
  if not public.has_role(p_user, 'document', p_id, 'owner') then
    raise exception 'forbidden';
  end if;
  return v_doc;
end;
$$;

-- Gives a user a role on a document: creates the grant, or revives and resets their
-- existing row (keeping its ID). Returns the grant ID. Callers check the owner rule and
-- whether this would be a downgrade.
create function public._set_user_grant(
  p_document_id uuid, p_principal uuid, p_role text, p_granted_by uuid, p_source_link_id uuid
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  insert into public.access_grants as g
    (id, resource_type, resource_id, principal_type, principal_id, role, source_link_id, granted_by)
  values
    (public._uuidv7(), 'document', p_document_id, 'user', p_principal, p_role,
     p_source_link_id, p_granted_by)
  on conflict (resource_type, resource_id, principal_type, principal_id) do update
  set role = excluded.role,
      revoked_at = null,
      source_link_id = excluded.source_link_id,
      granted_by = excluded.granted_by,
      version = g.version + 1,
      updated_at = now()
  returning id;
$$;

-- Validates a role offered by sharing: never the owner role.
create function public._check_sharing_role(p_role text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_role = 'owner' then
    raise exception 'owner_rule';
  end if;
  if p_role is null or p_role not in ('viewer', 'commenter', 'editor') then
    raise exception 'invalid';
  end if;
end;
$$;

-- Invites ------------------------------------------------------------------------------

-- Owner only. The email is trimmed before it is matched or stored, and must look like an
-- address. If exactly one user with a confirmed email matches, they get the role directly
-- (like grant.set); if none does, a pending invite is stored (or a previous one for that
-- email revived). Several matches are ambiguous: the owner then picks one from
-- search_profiles and uses grant.set.
--
-- The matched profile is read with for key share, so an invite for a user whose account
-- deletion is running (delete_account_data holds the profile for update) waits, then
-- re-reads the committed tombstone. Its email is gone, so the address matches no one and a
-- pending invite is made instead of a grant the deletion would have missed. Lock order:
-- the caller's profile, the document, then the invitee's profile; the deletion never locks
-- a document the invitee does not own, so no cycle.
create function public.create_invite(p_resource_id uuid, p_email extensions.citext, p_role text)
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

  -- An aggregate cannot take a row lock, so the matches are collected with array().
  v_matches := array(
    select p.id
    from public.profiles p
    join auth.users u on u.id = p.id
    where p.email operator(extensions.=) v_email and u.email_confirmed_at is not null
    for key share of p
  );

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

-- Owner only.
create function public.revoke_invite(p_invite_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
  v_invite public.invites;
begin
  select * into v_invite from public.invites where id = p_invite_id for update;
  if not found then
    raise exception 'not_found';
  end if;
  perform public._owned_document(v_user, v_invite.resource_id);
  update public.invites set revoked_at = now() where id = p_invite_id and revoked_at is null;
end;
$$;

-- Owner only: the document's pending (not accepted, not revoked) invites.
create function public.list_invites(p_resource_id uuid)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
begin
  perform public._owned_document(v_user, p_resource_id);
  return query
    select to_jsonb(i) from public.invites i
    where i.resource_type = 'document' and i.resource_id = p_resource_id
      and i.accepted_at is null and i.revoked_at is null
    order by i.created_at;
end;
$$;

-- Called after sign-in. Converts every live, unexpired invite for the caller's confirmed
-- email into a grant (never lowering a role they already have). Returns how many
-- invites were accepted. Each invite's document is share-locked too, so a concurrent
-- ownership transfer to this user cannot be overwritten on the strength of a stale role
-- check.
create function public.accept_pending_invites()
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

-- Share links --------------------------------------------------------------------------

-- Owner only, on a live document. Returns the raw token (base64url, 43 characters); only
-- its sha256 is stored, so it can never be shown again.
create function public.create_share_link(
  p_resource_id uuid, p_role text, p_expires_at timestamptz default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
  v_token text;
begin
  perform public._check_sharing_role(p_role);
  if p_expires_at is not null and p_expires_at <= now() then
    raise exception 'invalid';
  end if;
  perform public._m_owned_live_document(v_user, p_resource_id);
  v_token := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  insert into public.share_links (resource_type, resource_id, token_hash, role, created_by, expires_at)
  values ('document', p_resource_id, extensions.digest(v_token, 'sha256'), p_role, v_user, p_expires_at);
  return v_token;
end;
$$;

-- Owner only. Also revokes every live grant still sourced from the link; a grant whose
-- role the owner has since changed is a direct grant (source_link_id cleared) and stays.
create function public.revoke_share_link(p_link_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
  v_link public.share_links;
  v_principal uuid;
begin
  select * into v_link from public.share_links where id = p_link_id for update;
  if not found then
    raise exception 'not_found';
  end if;
  perform public._owned_document(v_user, v_link.resource_id);
  update public.share_links set revoked_at = now() where id = p_link_id and revoked_at is null;
  for v_principal in
    select principal_id from public.access_grants
    where source_link_id = p_link_id and revoked_at is null and principal_type = 'user'
  loop
    perform public._revoke_user_grant(v_link.resource_id, v_principal);
  end loop;
end;
$$;

-- Owner only: the document's live links, never with token_hash.
create function public.list_share_links(p_resource_id uuid)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
begin
  perform public._owned_document(v_user, p_resource_id);
  return query
    select to_jsonb(l) - 'token_hash' from public.share_links l
    where l.resource_type = 'document' and l.resource_id = p_resource_id
      and l.revoked_at is null
    order by l.created_at;
end;
$$;

-- Any signed-in user. Gives the caller the link's role (creating or reviving their grant,
-- or raising a lower role, never lowering one), sourced from the link. Returns the
-- document ID; the client then pulls.
--
-- A share link never changes a direct grant (maintainer decision, 2026-12-02): a caller
-- with a live direct grant (no source_link_id) just gets the document ID back, and the
-- owner raises roles directly. So revoking a link never takes away access the owner gave
-- directly. A grant from another link can still be raised, and becomes sourced from this
-- link.
create function public.redeem_share_link(p_token text)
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

-- Copy authorization (§7.3) --------------------------------------------------------------

-- True when the caller may copy the document: it is live, and they are its owner, or a
-- collaborator while allow_copies is on.
create function public.authorize_copy(p_source_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := public._require_user();
begin
  return coalesce((
    select public.has_role(v_user, 'document', d.id, 'owner')
           or (d.allow_copies and public.has_role(v_user, 'document', d.id, 'viewer'))
    from public.documents d
    where d.id = p_source_id and d.deleted_at is null and d.purged_at is null
  ), false);
end;
$$;

-- Profile search (§8) ------------------------------------------------------------------

-- Sharing search, at most 10 results, never the caller and never a tombstone. An exact
-- email (any case) finds anyone, possibly several profiles; names and partial emails only
-- match co-users (private.profile_visibility).
create function public.search_profiles(p_query text)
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
           or (exists (
                 select 1 from private.profile_visibility v
                 where v.viewer_id = v_user and v.profile_id = p.id and v.via = 'co_user'
               )
               and (p.display_name ilike v_pattern or p.email::text ilike v_pattern)))
    order by (p.email operator(extensions.=) v_query::extensions.citext) desc, p.display_name, p.id
    limit 10;
end;
$$;

-- Privileges ---------------------------------------------------------------------------

revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function
  public.search_profiles(text),
  public.create_invite(uuid, extensions.citext, text),
  public.revoke_invite(uuid),
  public.list_invites(uuid),
  public.accept_pending_invites(),
  public.create_share_link(uuid, text, timestamptz),
  public.revoke_share_link(uuid),
  public.list_share_links(uuid),
  public.redeem_share_link(text),
  public.authorize_copy(uuid)
  to authenticated;
grant execute on function
  private.can_view_document(uuid),
  private.can_see_profile(uuid),
  private.is_resource_owner(text, uuid)
  to authenticated;
