-- The access rule (ADR 0002, spec §4.10, §6.4 rule 5).
--
-- Who can access a resource, and whose profiles each user can see, is stated once, in two
-- views in schema private. effective_role (and so has_role and every RLS policy), pull, and
-- sharing search read them; nothing else joins access_grants to decide access. In V2 only
-- private.access learns about groups and projects.
--
-- They are views, not functions, so Postgres always inlines them: a caller's
-- `where user_id = ... and resource_id = ...` reaches the access_grants indexes. A
-- security definer or `set search_path` function is never inlined, and an RLS check would
-- then compute every resource the user can reach for each row it tests. Clients cannot
-- read either view; only the security definer functions below do.
--
-- Grant-holder questions (is a document shared, which grants are on it) stay plain reads of
-- access_grants: they ask who holds a grant, not who can access.

-- Users with access ---------------------------------------------------------------------

-- One row per user per resource they can access, with their role. Lifecycle (trashed,
-- purged) is not part of it: callers check that, because the owner can still read a
-- trashed document (spec §4.10). In V2, a user reaching a resource through several grants
-- gets several rows; effective_role takes the highest.
create view private.access as
  select g.principal_id as user_id, g.resource_type, g.resource_id, g.role
  from public.access_grants g
  where g.principal_type = 'user' and g.revoked_at is null;

-- Visible profiles ------------------------------------------------------------------------

-- Which profiles a viewer may see, and why (via):
--   self:    their own;
--   co_user: users with access to a resource they can access;
--   named:   anyone a grant on such a resource names, as its principal or as granted_by,
--            revoked grants included, so people who left, were revoked, or deleted their
--            account stay named on the documents they were part of.
-- RLS allows all three. Pull sends a profile's later changes only for self and co_user, and
-- for named only once it is a tombstone (spec §6.4 rule 5): a former collaborator's live
-- profile changes stop reaching people they no longer share anything with.
create view private.profile_visibility as
  select p.id as viewer_id, p.id as profile_id, 'self'::text as via
  from public.profiles p
  union all
  select mine.user_id, theirs.user_id, 'co_user'
  from private.access mine
  join private.access theirs
    on theirs.resource_type = mine.resource_type and theirs.resource_id = mine.resource_id
  union all
  select a.user_id, g.principal_id, 'named'
  from private.access a
  join public.access_grants g
    on g.resource_type = a.resource_type and g.resource_id = a.resource_id
  where g.principal_type = 'user'
  union all
  select a.user_id, g.granted_by, 'named'
  from private.access a
  join public.access_grants g
    on g.resource_type = a.resource_type and g.resource_id = a.resource_id
  where g.granted_by is not null;

revoke all on private.access, private.profile_visibility
  from public, anon, authenticated, service_role;

-- effective_role -------------------------------------------------------------------------

-- Changes from the previous version: reads private.access instead of access_grants.
create or replace function public.effective_role(p_user uuid, p_resource_type text, p_resource_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select a.role from private.access a
  where a.user_id = p_user and a.resource_type = p_resource_type
    and a.resource_id = p_resource_id
  order by public.role_rank(a.role) desc
  limit 1;
$$;

-- Profile RLS ----------------------------------------------------------------------------

-- True when the caller may see p_id's profile. Replaces shares_document_with, which saw
-- only users sharing a live grant and so disagreed with what pull sends.
create function private.can_see_profile(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.profile_visibility v
    where v.viewer_id = (select auth.uid()) and v.profile_id = p_id
  );
$$;

drop policy profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or private.can_see_profile(id));

-- Changes from the previous version: name matches are limited to co-users through
-- private.profile_visibility instead of shares_document_with. Same set as before.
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
           or (exists (
                 select 1 from private.profile_visibility v
                 where v.viewer_id = v_user and v.profile_id = p.id and v.via = 'co_user'
               )
               and (p.display_name ilike v_pattern or p.email::text ilike v_pattern)))
    order by (p.email operator(extensions.=) v_query::extensions.citext) desc, p.display_name, p.id
    limit 10;
end;
$$;

drop function private.shares_document_with(uuid);

-- Pull -----------------------------------------------------------------------------------

-- Changes from the previous version: documents come from private.access, and profiles from
-- private.profile_visibility, which states the tombstone widening and adds granted_by.
create or replace function public._pull_candidates(p_user uuid, p_cursor bigint)
returns table (kind text, key uuid, seq bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with my_documents as (
    select a.resource_id as id from private.access a
    where a.user_id = p_user and a.resource_type = 'document'
  )
  select 'grant', g.id, g.change_seq from public.access_grants g
  where g.principal_type = 'user' and g.principal_id = p_user and g.change_seq > p_cursor
  union
  select 'grant', g.id, g.change_seq from public.access_grants g
  join my_documents m on g.resource_type = 'document' and g.resource_id = m.id
  where g.change_seq > p_cursor
  union
  select 'document', d.id, d.change_seq from public.documents d
  join my_documents m on d.id = m.id
  where d.change_seq > p_cursor
  union
  select 'user_state', s.document_id, s.change_seq from public.document_user_state s
  where s.user_id = p_user and s.change_seq > p_cursor
  union
  select 'profile', p.id, p.change_seq
  from private.profile_visibility v
  join public.profiles p on p.id = v.profile_id
  where v.viewer_id = p_user and p.change_seq > p_cursor
    and (v.via <> 'named' or p.deleted_at is not null);
$$;

-- Changes from the previous version: rule 5's "every principal named by a grant in this
-- page" also names each grant's granted_by, and is limited to profiles the caller may see
-- (private.profile_visibility), so a user's own revoked grant on a document they lost
-- sends nobody else's profile. Earlier changes: the caller comes from _require_user; the
-- last page's cursor is at least the sync clock; p_limit is capped at 1000.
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
    -- Rule 5: plus every visible profile a grant in this page names.
    named as (
      select principal_id as id from grants where principal_type = 'user'
      union
      select granted_by from grants where granted_by is not null
    ),
    profs as (
      select p.* from public.profiles p
      where p.id in (select key from page where kind = 'profile')
         or p.id in (
           select v.profile_id from private.profile_visibility v
           where v.viewer_id = v_user and v.profile_id in (select id from named)
         )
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

-- Account deletion -----------------------------------------------------------------------

-- Changes from the previous version: the tombstone's display name is "Unknown user", how
-- the app shows anyone it cannot name (maintainer decision, 2026-12-03). See the previous
-- version for the concurrency notes, which still hold.
create or replace function public.delete_account_data(p_user uuid)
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
  -- For update conflicts with _require_user's key share.
  select deleted_at into v_deleted_at from public.profiles where id = p_user
  for update;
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
  set deleted_at = now(), display_name = 'Unknown user', avatar_url = null, email = null,
      updated_at = now()
  where id = p_user;
end;
$$;

-- Privileges -----------------------------------------------------------------------------

-- New functions get no execute by default (sync_foundation); create or replace keeps the
-- existing grants of the others.
grant execute on function private.can_see_profile(uuid) to authenticated;
