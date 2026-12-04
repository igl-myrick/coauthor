-- Foundation: extensions, UUIDv7 helpers, the sync clock with change_seq stamping,
-- profiles kept in step with Supabase Auth, and the signed-in caller (spec §4.1, §4.2).
--
-- Migrations before this baseline were squashed into it (ADR 0003). Each later change to a
-- function here is a new migration; keep functions small, so a change replaces the small
-- piece that changed rather than copying a whole entry point.

-- Extensions ---------------------------------------------------------------------------

create extension if not exists citext with schema extensions;
-- Supabase installs pg_cron into pg_catalog (its jobs live in schema cron).
create extension if not exists pg_cron with schema pg_catalog;

-- UUIDv7 -------------------------------------------------------------------------------

-- A UUIDv7: 48-bit big-endian Unix milliseconds, version 7, variant 10, random rest.
-- Server-created synced rows use this; clients generate their own.
create function public._uuidv7()
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  bytes bytea := extensions.gen_random_bytes(16);
  millis bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  -- int8send gives 8 big-endian bytes; the low 6 are the 48-bit timestamp.
  bytes := overlay(bytes placing substring(int8send(millis) from 3) from 1 for 6);
  bytes := set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 112);  -- version 7
  bytes := set_byte(bytes, 8, (get_byte(bytes, 8) & 63) | 128);  -- variant 10
  return encode(bytes, 'hex')::uuid;
end;
$$;

-- True when the ID's version nibble is 7. Synced-row IDs are checked with this.
create function public._is_uuidv7(id uuid)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select substr(id::text, 15, 1) = '7';
$$;

-- Sync clock ---------------------------------------------------------------------------

-- One row. Each transaction that changes synced rows takes one value from it at commit;
-- the row lock makes commit order equal change_seq order, so a pull cursor never skips.
create table public.sync_clock (
  id  boolean primary key default true check (id),
  seq bigint not null default 0
);
insert into public.sync_clock default values;

-- The transaction's change_seq: taken from the clock on first call, then reused, so every
-- row a transaction writes gets the same value. Security definer because it runs at
-- commit as the committing role, which has no access to sync_clock (R1).
create function public._next_txn_seq()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  cached text := current_setting('coauthor.txn_seq', true);
  next_seq bigint;
begin
  if cached is null or cached = '' then
    update public.sync_clock set seq = seq + 1 returning seq into next_seq;
    perform set_config('coauthor.txn_seq', next_seq::text, true);  -- transaction-local
    return next_seq;
  end if;
  return cached::bigint;
end;
$$;

-- BEFORE INSERT OR UPDATE on every synced table: a written row has no change_seq until
-- the deferred stamp gives it one at commit. Skipped while the stamp itself writes.
create function public._clear_change_seq()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_setting('coauthor.stamping', true) = 'on' then
    return new;
  end if;
  new.change_seq := null;
  return new;
end;
$$;

-- Deferred AFTER INSERT OR UPDATE constraint trigger on every synced table. Trigger
-- arguments name the primary key columns. At commit it stamps the row with the
-- transaction's change_seq, so the clock lock is held only while the commit runs.
-- Security definer because it runs at commit as the committing role (R1).
create function public._stamp_change_seq()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  key_match text;
begin
  if new.change_seq is not null then
    return null;
  end if;
  select string_agg(format('%I = ($2).%I', col, col), ' and ')
    into key_match
    from unnest(tg_argv) as col;
  perform set_config('coauthor.stamping', 'on', true);
  execute format('update %I.%I set change_seq = $1 where %s', tg_table_schema, tg_table_name, key_match)
    using public._next_txn_seq(), new;
  perform set_config('coauthor.stamping', 'off', true);
  return null;
end;
$$;

-- Profiles -----------------------------------------------------------------------------

-- One per Supabase Auth user, keyed by the Auth user ID. Read-only to clients; kept in
-- step with OAuth metadata by the trigger on auth.users below.
--
-- Account deletion (spec §4.2) turns the profile into a tombstone: deleted_at set, the row
-- anonymised, and the Auth user deleted. The row stays, so grants, comments and history
-- still resolve a name; that is why id has no foreign key to auth.users.
create table public.profiles (
  id           uuid primary key,             -- the auth.users id; no foreign key (above)
  display_name text not null,
  avatar_url   text,
  email        extensions.citext,            -- not unique: see spec §4.2; null on a tombstone
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  change_seq   bigint,                       -- null only until the commit-time stamp
  deleted_at   timestamptz,                  -- set by account deletion
  constraint profiles_email_unless_deleted check (deleted_at is not null or email is not null)
);
create index on public.profiles (email);
create index on public.profiles (change_seq);

create trigger profiles_clear_change_seq
  before insert or update on public.profiles
  for each row execute function public._clear_change_seq();

create constraint trigger profiles_stamp_change_seq
  after insert or update on public.profiles
  deferrable initially deferred
  for each row execute function public._stamp_change_seq('id');

alter table public.profiles enable row level security;

-- Creates or refreshes the user's profile from Auth's OAuth metadata. Writes nothing when
-- nothing visible changed, so a sign-in does not move the profile's change_seq.
create function public._sync_profile_from_auth()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  insert into public.profiles (id, display_name, avatar_url, email)
  values (
    new.id,
    coalesce(
      nullif(meta ->> 'full_name', ''),
      nullif(meta ->> 'name', ''),
      nullif(meta ->> 'user_name', ''),
      split_part(new.email, '@', 1)
    ),
    meta ->> 'avatar_url',
    new.email
  )
  on conflict (id) do update
    set display_name = excluded.display_name,
        avatar_url = excluded.avatar_url,
        email = excluded.email,
        updated_at = now()
    where (public.profiles.display_name, public.profiles.avatar_url, public.profiles.email)
      is distinct from (excluded.display_name, excluded.avatar_url, excluded.email);
  return null;
end;
$$;

create trigger profiles_sync_from_auth
  after insert or update of email, raw_user_meta_data on auth.users
  for each row execute function public._sync_profile_from_auth();

-- The signed-in caller ---------------------------------------------------------------------

-- The signed-in caller, or 'forbidden'. A caller without a profile, or with a tombstoned
-- one, is refused: a deleted account may still hold a valid JWT until it expires.
--
-- Volatile, and the caller's profile is read with for key share. delete_account_data
-- locks the profile for update first, so a write that passed this check finishes before
-- the deletion goes on (and the deletion sees what it wrote), and one that arrives during
-- the deletion waits, then re-reads the committed tombstone and is refused. In a read-only
-- transaction (PostgREST runs RPCs on stable functions in one) row locks are not allowed,
-- so the check is a plain read there: such a caller cannot write, so it needs no
-- serialising with the deletion.
create function public._require_user()
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'forbidden';
  end if;
  if current_setting('transaction_read_only') = 'on' then
    perform 1 from public.profiles where id = auth.uid() and deleted_at is null;
  else
    perform 1 from public.profiles
    where id = auth.uid() and deleted_at is null
    for key share;
  end if;
  if not found then
    raise exception 'forbidden';
  end if;
  return auth.uid();
end;
$$;

-- Privileges ---------------------------------------------------------------------------

alter table public.sync_clock enable row level security;

revoke all on public.sync_clock, public.profiles from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

-- Later objects start closed; later migrations grant only what they mean to expose.
-- The global form is needed for public: a per-schema revoke cannot remove it (R3).
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
