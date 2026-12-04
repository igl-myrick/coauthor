-- Pull: pull_changes and the sync horizon (spec §6.4, §6.5).

-- The highest change_seq among tombstones that have been hard-deleted. A cursor below
-- it may have missed a deletion, so the client must do a full pull (reset_required).
create table public.sync_horizon (
  id  boolean primary key default true check (id),  -- single row
  seq bigint not null default 0
);
insert into public.sync_horizon default values;
alter table public.sync_horizon enable row level security;
revoke all on public.sync_horizon from anon, authenticated;

-- Every row the user may receive whose change_seq is after the cursor (spec §6.4 rules
-- 1, 3, 4 and 5; rule 2 and rule 5's extras are added per page by pull_changes):
--   own grants, revoked ones included;
--   documents and grants on documents the user can access (private.access; trashed rows
--   included);
--   own personal state;
--   profiles from private.profile_visibility: their own and co-users' changes, and a
--   named profile only once it is a tombstone. A user who left a document earlier is not a
--   co-user any more, yet their comments and "shared by" lines stay in it, so a tombstone
--   reaches everyone on a document the deleted user ever held a grant on. A live user's
--   profile changes reach only the users they share access with.
create function public._pull_candidates(p_user uuid, p_cursor bigint)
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

-- Returns the changes the caller has not seen since p_cursor, one page at a time:
--   { documents, grants, user_state, profiles, removed, cursor, has_more }
-- or { reset_required: true } when the cursor is below the sync horizon. p_limit is
-- capped at 1000.
-- A page ends on a change_seq boundary: it holds the first p_limit candidate rows plus
-- every other row sharing the last one's change_seq, so a transaction's rows are never
-- split across pages. Stable, so every query here reads one snapshot.
--
-- The last page's cursor is at least the sync clock. The horizon is global, so a user
-- whose own rows are all older than the newest hard-deleted tombstone would otherwise be
-- told to reset on every pull. Safe because the function is stable (one snapshot) and
-- commit order equals change_seq order: every row with a seq up to the clock value read
-- here is visible, and none of them is a candidate for this user.
--
-- Rule 5's "every principal named by a grant in this page" names each grant's principal
-- and granted_by, limited to profiles the caller may see, so a user's own revoked grant
-- on a document they lost sends nobody else's profile.
create function public.pull_changes(p_cursor bigint, p_limit int default 500)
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

grant execute on function public.pull_changes(bigint, int) to authenticated;
