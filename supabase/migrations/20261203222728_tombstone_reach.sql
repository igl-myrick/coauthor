-- Tombstone reach (spec §6.4 rule 5, §4.2).
--
-- A profile tombstone reaches current collaborators through the grants account deletion
-- revokes. A user who left a document earlier is not a collaborator any more, yet their
-- comments and "shared by" lines stay in it, so its collaborators would keep showing their
-- real name. Tombstones therefore also go to everyone holding a live grant on a document
-- the deleted user ever held a grant on, revoked ones included.
--
-- Only tombstones widen. A live user's profile changes still reach only the users they
-- share a live grant with, so people removed from a document stop getting their updates.

create or replace function public._pull_candidates(p_user uuid, p_cursor bigint)
returns table (kind text, key uuid, seq bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with my_documents as (
    select resource_id as id from public.access_grants
    where resource_type = 'document' and principal_type = 'user'
      and principal_id = p_user and revoked_at is null
  ),
  co_users as (
    select g.principal_id as id
    from public.access_grants g
    join my_documents m on g.resource_type = 'document' and g.resource_id = m.id
    where g.principal_type = 'user' and g.revoked_at is null
    union
    select p_user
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
  select 'profile', p.id, p.change_seq from public.profiles p
  join co_users c on c.id = p.id
  where p.change_seq > p_cursor
  union
  select 'profile', p.id, p.change_seq from public.profiles p
  where p.deleted_at is not null and p.change_seq > p_cursor
    and exists (
      select 1 from public.access_grants g
      join my_documents m on g.resource_type = 'document' and g.resource_id = m.id
      where g.principal_type = 'user' and g.principal_id = p.id
    );
$$;
