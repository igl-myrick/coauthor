-- Documents, access grants and personal document state; the owner rule; the access rule
-- and the role helpers (the only place roles are computed); RLS; and the access_changed
-- notification (spec §2, §4.3–4.5, §4.10–4.11, §6.4 rule 5, §7.2; ADR 0001, ADR 0002).

-- Tables -------------------------------------------------------------------------------

create table public.documents (
  id                uuid primary key check (public._is_uuidv7(id)),  -- client UUIDv7
  title             text not null default '' check (char_length(title) <= 500),
  allow_copies      boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  content_edited_at timestamptz,                    -- last edited, throttled (§4.3)
  deleted_at        timestamptz,                    -- trashed
  deleted_by        uuid references public.profiles (id),
  purged_at         timestamptz,                    -- tombstone
  version           integer not null default 1,
  change_seq        bigint                          -- null only until the commit-time stamp
);
create index on public.documents (deleted_at) where deleted_at is not null and purged_at is null;
create index on public.documents (change_seq);

create table public.access_grants (
  id             uuid primary key check (public._is_uuidv7(id)),
  resource_type  text not null check (resource_type in ('document')),
  resource_id    uuid not null,                     -- polymorphic; checked by trigger below
  principal_type text not null check (principal_type in ('user')),
  principal_id   uuid not null,
  role           text not null check (role in ('viewer', 'commenter', 'editor', 'owner')),
  source_link_id uuid,                              -- FK to share_links added with that table
  granted_by     uuid references public.profiles (id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  revoked_at     timestamptz,                       -- revoked or left
  version        integer not null default 1,
  change_seq     bigint,
  unique (resource_type, resource_id, principal_type, principal_id)
);
create index on public.access_grants (principal_type, principal_id, resource_type)
  where revoked_at is null;
create index on public.access_grants (resource_type, resource_id);
create index on public.access_grants (change_seq);
-- At most one live owner grant per resource. Not deferrable, so a transfer demotes first.
create unique index access_grants_one_owner
  on public.access_grants (resource_type, resource_id)
  where role = 'owner' and revoked_at is null;

create table public.document_user_state (
  user_id             uuid not null references public.profiles (id) on delete cascade,
  document_id         uuid not null references public.documents (id),
  starred             boolean not null default false,
  starred_changed_at  timestamptz,                  -- client time of the last star/unstar
  archived            boolean not null default false,
  archived_changed_at timestamptz,
  last_opened_at      timestamptz,
  change_seq          bigint,
  primary key (user_id, document_id)
);
create index on public.document_user_state (user_id, change_seq);

-- Stamping (see the foundation migration) ------------------------------------------------

create trigger documents_clear_change_seq
  before insert or update on public.documents
  for each row execute function public._clear_change_seq();
create constraint trigger documents_stamp_change_seq
  after insert or update on public.documents
  deferrable initially deferred
  for each row execute function public._stamp_change_seq('id');

create trigger access_grants_clear_change_seq
  before insert or update on public.access_grants
  for each row execute function public._clear_change_seq();
create constraint trigger access_grants_stamp_change_seq
  after insert or update on public.access_grants
  deferrable initially deferred
  for each row execute function public._stamp_change_seq('id');

create trigger document_user_state_clear_change_seq
  before insert or update on public.document_user_state
  for each row execute function public._clear_change_seq();
create constraint trigger document_user_state_stamp_change_seq
  after insert or update on public.document_user_state
  deferrable initially deferred
  for each row execute function public._stamp_change_seq('user_id', 'document_id');

-- Resource check -----------------------------------------------------------------------

-- resource_id has no FK (it is polymorphic), so check the referenced row exists.
-- Security definer: it must see documents regardless of the writer's role (R1).
create function public._check_grant_resource()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.resource_type = 'document'
     and not exists (select 1 from public.documents where id = new.resource_id) then
    raise exception 'document % does not exist', new.resource_id
      using errcode = 'foreign_key_violation';
  end if;
  return new;
end;
$$;

create trigger access_grants_resource_check
  before insert or update of resource_type, resource_id on public.access_grants
  for each row execute function public._check_grant_resource();

-- Owner rule ---------------------------------------------------------------------------

-- Raises unless the document is purged, missing, or has exactly one live owner grant.
create function public._assert_one_owner(p_document_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.documents where id = p_document_id and purged_at is null)
     and (select count(*) from public.access_grants
          where resource_type = 'document' and resource_id = p_document_id
            and role = 'owner' and revoked_at is null) <> 1 then
    raise exception 'document % must have exactly one owner', p_document_id
      using errcode = 'raise_exception';
  end if;
end;
$$;

-- Deferred, so document.create may insert the document before its owner grant, and a
-- transfer may demote before it promotes. Security definer: at commit it runs as the
-- committing role, and RLS would hide grants from, say, a user who just left (R1).
create function public._check_owner_rule()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'documents' then
    perform public._assert_one_owner(new.id);
    return null;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.resource_type = 'document' then
    perform public._assert_one_owner(new.resource_id);
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.resource_type = 'document'
     and (tg_op = 'DELETE' or old.resource_id is distinct from new.resource_id) then
    perform public._assert_one_owner(old.resource_id);
  end if;
  return null;
end;
$$;

-- `set constraints public.access_grants_owner_check, public.documents_owner_check
-- immediate` addresses these two by name (apply_mutations relies on it).
create constraint trigger access_grants_owner_check
  after insert or delete or update of role, revoked_at, resource_type, resource_id
  on public.access_grants
  deferrable initially deferred
  for each row execute function public._check_owner_rule();
create constraint trigger documents_owner_check
  after insert on public.documents
  deferrable initially deferred
  for each row execute function public._check_owner_rule();

-- The access rule (ADR 0002) ---------------------------------------------------------------
--
-- Who can access a resource, and whose profiles each user can see, is stated once, in two
-- views in schema private (not exposed by the Data API, R2). effective_role (and so
-- has_role and every RLS policy), pull, and sharing search read them; nothing else joins
-- access_grants to decide access. In V2 only private.access learns about groups and
-- projects.
--
-- They are views, not functions, so Postgres always inlines them: a caller's
-- `where user_id = ... and resource_id = ...` reaches the access_grants indexes. A
-- security definer or `set search_path` function is never inlined, and an RLS check would
-- then compute every resource the user can reach for each row it tests. Clients cannot
-- read either view; only security definer functions do.
--
-- Grant-holder questions (is a document shared, which grants are on it) stay plain reads of
-- access_grants: they ask who holds a grant, not who can access.

create schema private;
revoke all on schema private from public;

-- One row per user per resource they can access, with their role. Lifecycle (trashed,
-- purged) is not part of it: callers check that, because the owner can still read a
-- trashed document (spec §4.10). In V2, a user reaching a resource through several grants
-- gets several rows; effective_role takes the highest.
create view private.access as
  select g.principal_id as user_id, g.resource_type, g.resource_id, g.role
  from public.access_grants g
  where g.principal_type = 'user' and g.revoked_at is null;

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

-- Role helpers (the single source of truth for roles, spec §4.10) -------------------------

create function public.role_rank(p_role text)
returns int
language sql
immutable
set search_path = ''
as $$
  select case p_role
    when 'viewer' then 1
    when 'commenter' then 2
    when 'editor' then 3
    when 'owner' then 4
  end;
$$;

-- The principal's live role on the resource, or null, from private.access. Nothing else
-- computes a role.
create function public.effective_role(p_user uuid, p_resource_type text, p_resource_id uuid)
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

create function public.has_role(
  p_user uuid, p_resource_type text, p_resource_id uuid, p_min text
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    public.role_rank(public.effective_role(p_user, p_resource_type, p_resource_id))
      >= public.role_rank(p_min),
    false
  );
$$;

-- RLS helpers --------------------------------------------------------------------------

-- True when the caller holds any live role on the document.
create function private.can_view_document(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_role((select auth.uid()), 'document', p_id, 'viewer');
$$;

-- True when the caller may see p_id's profile (private.profile_visibility), so RLS allows
-- exactly the profiles pull sends.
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

-- RLS (select only; all writes go through RPCs) --------------------------------------------

alter table public.documents enable row level security;
alter table public.access_grants enable row level security;
alter table public.document_user_state enable row level security;

create policy documents_select on public.documents
  for select to authenticated
  using (private.can_view_document(id));

create policy access_grants_select on public.access_grants
  for select to authenticated
  using (principal_id = (select auth.uid()) or private.can_view_document(resource_id));

create policy document_user_state_select on public.document_user_state
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy profiles_select on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or private.can_see_profile(id));

-- access_changed ---------------------------------------------------------------------------

-- Tells the Hocuspocus server to re-check open connections on the document (§7.2).
-- Skipped for the commit-time stamp, which changes nothing about access.
create function public._notify_access_changed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_setting('coauthor.stamping', true) = 'on' then
    return null;
  end if;
  if tg_table_name = 'documents' then
    perform pg_notify('access_changed', new.id::text);
  else
    perform pg_notify('access_changed', coalesce(new.resource_id, old.resource_id)::text);
  end if;
  return null;
end;
$$;

create trigger access_grants_notify_access_changed
  after insert or update or delete on public.access_grants
  for each row execute function public._notify_access_changed();

create trigger documents_notify_access_changed
  after update of deleted_at, purged_at on public.documents
  for each row
  when (old.deleted_at is distinct from new.deleted_at
        or old.purged_at is distinct from new.purged_at)
  execute function public._notify_access_changed();

-- Privileges ---------------------------------------------------------------------------

revoke all on public.documents, public.access_grants, public.document_user_state
  from anon, authenticated;
grant select on public.documents, public.access_grants, public.document_user_state,
  public.profiles to authenticated;

revoke execute on all functions in schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.can_view_document(uuid), private.can_see_profile(uuid)
  to authenticated;
