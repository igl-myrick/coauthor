-- Documents, access grants and personal document state; the owner rule; the role helpers
-- (the only place roles are computed); RLS; and the access_changed notification
-- (spec §2, §4.3–4.5, §4.10–4.11, §7.2; ADR 0001).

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

-- Stamping (see sync_foundation) ---------------------------------------------------------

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

-- The principal's live role on the resource, or null. In V2 this learns about groups and
-- project inheritance; nothing else computes a role.
create function public.effective_role(p_user uuid, p_resource_type text, p_resource_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.access_grants
  where resource_type = p_resource_type and resource_id = p_resource_id
    and principal_type = 'user' and principal_id = p_user
    and revoked_at is null;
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

-- RLS helpers (schema private: not exposed by the Data API, R2) ---------------------------

create schema private;
revoke all on schema private from public;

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

-- True when the caller and p_other are both collaborators on some document.
create function private.shares_document_with(p_other uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.access_grants mine
    join public.access_grants theirs
      on theirs.resource_type = mine.resource_type and theirs.resource_id = mine.resource_id
    where mine.principal_type = 'user' and mine.principal_id = (select auth.uid())
      and mine.revoked_at is null
      and theirs.principal_type = 'user' and theirs.principal_id = p_other
      and theirs.revoked_at is null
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
  using (id = (select auth.uid()) or private.shares_document_with(id));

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

revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.can_view_document(uuid),
  private.shares_document_with(uuid) to authenticated;
