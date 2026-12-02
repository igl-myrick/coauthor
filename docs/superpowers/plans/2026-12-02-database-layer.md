# Database Layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the whole Postgres side of the spec (schema, owner rule, permission helpers, RLS, `apply_mutations`, `pull_changes`, content storage functions, sharing RPCs, scheduled jobs) as ordered Supabase migrations. Every piece is proven by integration tests against local Supabase.

**Architecture:**

- Eight migrations in `supabase/migrations/`, one per task, each self-contained.
- All synced tables are stamped with `change_seq` by a generic deferred trigger at commit time, so no writer can forget to stamp.
- `apply_mutations` is a thin dispatcher over one SQL function per mutation op (`_m_<op>`), so later migrations add ops without redefining the dispatcher.
- Tests live in a new test-only workspace package, `packages/db-tests`. It talks to the local database with the `postgres` driver and impersonates users the way PostgREST does: `set local role authenticated` plus `request.jwt.claims`.

**Tech Stack:** Postgres 17 (Supabase local, CLI 3.4.0), PL/pgSQL, `citext`, `pg_cron`, `pgcrypto` (preinstalled by Supabase in schema `extensions`), Vitest 5.1.2, `postgres` (driver, needs approval), `@types/node` (needs approval).

**Spec:** `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` (§2, §4, §6, §7.2's SQL parts, §8, §10). Also `docs/adr/0001-single-owner-as-access-grant.md`, `GLOSSARY.md`, and `CLAUDE.md`.

## Global Constraints

- **Migrations:** this plan is the maintainer notification for all eight migrations listed below. Never run `supabase db push` or `supabase link`. Create each file with `pnpm supabase migration new <name>` and never edit a migration from an earlier task. A fix to an earlier migration's objects goes in the current task's migration as `create or replace` or `alter`.
- **New dependencies:** only `postgres` and `@types/node`, both dev dependencies of `packages/db-tests`, pinned exactly. They need maintainer approval before Task 1.
- **IDs:** every synced row ID (`documents.id`, `access_grants.id`) must pass `_is_uuidv7(id)`. Server-created synced rows use `_uuidv7()`.
- **Roles:** only `role_rank`, `effective_role`, and `has_role` compute roles. No other SQL or TS may compare role names to decide access, except validating payload enums.
- **Owner rule:** exactly one live owner grant per non-purged document. It changes only through `document.create` and `grant.transferOwnership`; every other attempt is rejected with reason `owner_rule`.
- **Privileges:**
  - Every table has RLS enabled.
  - `anon` gets no table access and no function execution at all.
  - `authenticated` gets `select` only where §4.11 says so, and `execute` only on the public RPCs: `apply_mutations`, `pull_changes`, and the §8 functions, plus the RLS policy helpers in schema `private` (R2).
  - Every other function has `execute` revoked from `public`, `anon`, and `authenticated`.
  - The Supabase config has `auto_expose_new_tables` defaulting to true, so each migration explicitly revokes, then grants.
- **Schema `private`:** holds functions that RLS policies call. It is not in the API's `schemas` list, so PostgREST never exposes it. `authenticated` gets `usage` on the schema and `execute` on these helpers only (R2).
- **Function hygiene:** every `security definer` function sets `search_path = ''` and uses schema-qualified names (`public.`, `private.`, `extensions.`, `auth.`).
- **Trigger functions that read or write tables are `security definer`** (R1). Deferred triggers fire at COMMIT as whichever role is committing (`authenticated` after an RPC, `supabase_auth_admin` at sign-up, `service_role` from Hocuspocus), not as the RPC's definer.
- **Branch:** build on `feat/database-layer` (CLAUDE.md branch types), not the auto-named worktree branch.
- **Result shapes:** rows are returned as `to_jsonb(row)`, so keys are snake_case. The camelCase mapping is the client's job (later plan).
- **Vocabulary:** follow `GLOSSARY.md` in names, error messages, and comments. Say "trash", "purge", "revoke", "leave", "transfer"; never "delete" for documents.

**Migrations (in order, maintainer notified via this plan):**

| #   | Name                    | Adds                                                                                                        |
| --- | ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1   | `sync_foundation`       | extensions, `_uuidv7`, `_is_uuidv7`, `sync_clock`, stamping triggers, `profiles` + auth triggers            |
| 2   | `documents_and_grants`  | `documents`, `access_grants`, `document_user_state`, owner rule, role helpers, RLS, `access_changed` notify |
| 3   | `document_content`      | `document_content`, `store_document_content`, `fetch_document_content`, `touch_content_edited`              |
| 4   | `apply_mutations`       | `applied_mutations`, dispatcher, `document.create/update/trash/restore`, `userState.set/touch`              |
| 5   | `grant_mutations_purge` | `grant.set/revoke/leave/transferOwnership`, `purge_document`, `document.purge`                              |
| 6   | `pull_changes`          | `sync_horizon`, `pull_changes`                                                                              |
| 7   | `sharing_rpcs`          | `invites`, `share_links` (+ FK from `access_grants`), the §8 RPCs                                           |
| 8   | `scheduled_jobs`        | `purge_expired_trash`, `cleanup_tombstones`, `pg_cron` schedules, privileges audit                          |

## Review Focus

1. **Turbo replays a cached test pass after a migration changed.** The DB tests depend on database state, not package files. Expected: `packages/db-tests` sets `test.cache: false` (Task 1). Verify by editing a migration and seeing tests rerun.
2. **Server-only tables or internal functions reachable through the Data API.** Supabase grants new objects to `anon`/`authenticated` by default, and Postgres grants `execute` to `public`. Expected: a privileges audit that queries the catalogs fails on any grant outside the allowlist (Task 8, `privileges.test.ts`).
3. **One bad mutation aborts the whole batch.** This can happen through a deferred trigger firing at commit, or an exception escaping the per-mutation block. Expected: `[valid, owner-rule violation, valid]` returns `[applied, rejected owner_rule, applied]` and both valid writes persist (Task 5).
4. **A pull page splits a group of rows sharing one `change_seq`** (one transaction stamps all its rows with one value). Expected: a page never ends inside a seq group, so the next pull never skips its siblings (Task 6).
5. **Tests run against a stale or missing database.** Expected: `pnpm test` fails fast with "run `pnpm supabase start`" or "run `pnpm supabase db reset`" rather than with confusing SQL errors (Task 1 global setup).
6. **A deferred trigger fails at commit because the committing role lacks privileges.** Expected: sign-up as `supabase_auth_admin` and `apply_mutations` as `authenticated` both commit (R1, Task 1 and Task 4 tests).

## Plan review rulings (2026-12-02)

R1, R3, and R6 were proven against local Supabase (Postgres 17.12). The tasks below already include each ruling.

| #   | Ruling                                                                                                                                                                                                                                                                                                                                                                                                          | Task |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| R1  | `_next_txn_seq`, `_stamp_change_seq`, the owner-check trigger functions, and the resource-check trigger are `security definer`, owned by `postgres`. Deferred triggers run as the committing role, so without this `authenticated` (after an RPC) and `supabase_auth_admin` (at sign-up) get "permission denied" on `sync_clock`. Sign-up would break silently, because the harness inserts users as superuser. | 1, 2 |
| R2  | RLS policies call helpers in schema `private` (`private.can_view_document(uuid)`, `private.shares_document_with(uuid)`, `private.is_resource_owner(text, uuid)`). Each wraps `public.has_role((select auth.uid()), …)`. Postgres checks `execute` on functions called inside policies, and `has_role` stays revoked from `authenticated` so nobody can probe another user's role.                               | 2, 7 |
| R3  | Function defaults use the **global** form `alter default privileges for role postgres revoke execute on functions from public`. The per-schema form cannot revoke a global default and was a no-op: `anon` could still execute new functions.                                                                                                                                                                   | 1    |
| R4  | `pull_changes` counts the caller's visible profiles (own profile, plus profiles of users sharing a live grant) with `change_seq > p_cursor` as **candidates**. Otherwise a collaborator's rename on a quiet account never advances the cursor and is never delivered.                                                                                                                                           | 6    |
| R5  | A replayed `mutation_id` whose stored `user_id` differs from the caller returns `rejected invalid` with `row: null`, never the stored result. This stops one user's results and rows leaking to another.                                                                                                                                                                                                        | 4    |
| R6  | Supabase's `auth.users` has `users_email_partial_key` (unique on email `where is_sso_user = false`). The duplicate-email test creates its second user with `is_sso_user = true`.                                                                                                                                                                                                                                | 1    |
| R7  | The UUIDv7 ordering test waits 2 ms between IDs. Two IDs from the same millisecond compare at random.                                                                                                                                                                                                                                                                                                           | 1    |
| R8  | The Review Focus 3 test registers a throwaway op that really breaks the owner rule, then drops it, so it exercises the trigger backstop. Ops reject owner-rule cases themselves first. The dispatcher maps `unique_violation` on `access_grants_one_owner` to `owner_rule`.                                                                                                                                     | 4, 5 |
| R9  | `share_links` gets column-level `select` for `authenticated`, excluding `token_hash`.                                                                                                                                                                                                                                                                                                                           | 7    |
| R10 | Rejected `invalid`: `grant.set` or `create_invite` aimed at a principal with no profile. `create_invite` that matches the owner is rejected `owner_rule`. `create_invite` that matches an existing live collaborator changes their role (like `grant.set`), and one with a revoked grant revives it. Re-inviting an email revives the existing invite row.                                                      | 5, 7 |
| R11 | Every op and RPC that changes a row sets `updated_at = now()` on it (tables that have the column).                                                                                                                                                                                                                                                                                                              | 4–7  |
| R12 | Rows returned by `apply_mutations` carry `change_seq = null`, because the seq is assigned at commit. This is by design. The client plan must not read `change_seq` from push results.                                                                                                                                                                                                                           | 4    |
| R13 | Dependencies `postgres` and `@types/node` were approved by the maintainer on 2026-12-02.                                                                                                                                                                                                                                                                                                                        | 1    |

---

### Task 1: Test harness and sync foundation

**Files:**

- Create: `packages/db-tests/package.json`, `packages/db-tests/tsconfig.json`, `packages/db-tests/turbo.json`, `packages/db-tests/vitest.config.ts`
- Create: `packages/db-tests/src/global-setup.ts`, `packages/db-tests/src/harness.ts`
- Create: `packages/db-tests/src/foundation.test.ts`
- Create: `supabase/migrations/<ts>_sync_foundation.sql`
- Modify: `CLAUDE.md`, "Testing and definition of done": add one line saying `pnpm test` includes the DB tests and needs `pnpm supabase start` (and `pnpm supabase db reset` after migration changes).

**Interfaces:**

- Produces (`packages/db-tests/src/harness.ts`), used by every later task:
  - `sql: postgres.Sql`: superuser connection to `process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'`.
  - `createUser(opts?: { email?: string; name?: string; avatarUrl?: string; confirmed?: boolean; ssoUser?: boolean; asAuthAdmin?: boolean }): Promise<string>`
    - inserts into `auth.users` with `id = gen_random_uuid()`, `aud = role = 'authenticated'`, `raw_user_meta_data = { full_name, avatar_url }`, `is_sso_user = ssoUser ?? false`, and `email_confirmed_at = now()` unless `confirmed === false`
    - with `asAuthAdmin`, the insert runs in a transaction after `set local role supabase_auth_admin`, the role GoTrue uses (R1)
    - returns the user ID
    - defaults: a random `user-<8 hex>@example.com` email and the name `'Test User'`
  - `asUser<T>(userId: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T>`
    - one transaction: `set local role authenticated`, then `select set_config('request.jwt.claims', json_build_object('sub', userId, 'role', 'authenticated')::text, true)`, then `fn`, then **commit**
  - `asAnon<T>(fn)`: the same with role `anon` and no `sub`.
  - `newId(): Promise<string>`: `select public._uuidv7()`.
- Produces (SQL):
  - `public._uuidv7() returns uuid` (volatile)
  - `public._is_uuidv7(uuid) returns boolean` (immutable)
  - `public.sync_clock`
  - `public._next_txn_seq() returns bigint`
  - trigger functions `public._clear_change_seq()` and `public._stamp_change_seq()`
  - `public.profiles`

- [ ] **Step 1: Ask for and record dependency approval**

`postgres` and `@types/node` were approved by the maintainer on 2026-12-02 (R13). Run `pnpm add -D -E --filter @coauthor/db-tests postgres @types/node` after Step 2 creates the package.

- [ ] **Step 2: Create the package**

Follow the "Adding a package" recipe from the skeleton plan, with these differences:

- name `@coauthor/db-tests`
- no `exports` entry (it's test-only)
- `tsconfig.json` adds `"types": ["node"]`

Then:

- `turbo.json`: `{ "extends": ["//"], "tasks": { "test": { "cache": false } } }`
- `vitest.config.ts`: `test: { globalSetup: ['./src/global-setup.ts'], fileParallelism: false, testTimeout: 30_000, hookTimeout: 30_000 }`

- [ ] **Step 3: Write `global-setup.ts`**

It must:

- connect with the URL above;
- on connection failure, throw `"Local Supabase is not running. Run: pnpm supabase start"`;
- read the newest file name in `../../supabase/migrations` (its 14-digit prefix) and compare it with `select max(version) from supabase_migrations.schema_migrations`;
- if the two differ, throw `"Local database is behind supabase/migrations. Run: pnpm supabase db reset"`.

- [ ] **Step 4: Write the failing tests in `foundation.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { asUser, createUser, newId, sql } from './harness';

describe('uuidv7', () => {
  it('generates version-7 ids that pass the check and sort by time', async () => {
    const a = await newId();
    await new Promise((r) => setTimeout(r, 2)); // same-millisecond ids compare at random (R7)
    const b = await newId();
    expect(a[14]).toBe('7');
    const [row] =
      await sql`select public._is_uuidv7(${a}::uuid) as ok, ${a}::uuid < ${b}::uuid as ordered`;
    expect(row).toEqual({ ok: true, ordered: true });
    const [v4] = await sql`select public._is_uuidv7(gen_random_uuid()) as ok`;
    expect(v4!.ok).toBe(false);
  });
});

describe('profiles', () => {
  it('creates a profile from OAuth metadata when an auth user is inserted', async () => {
    const id = await createUser({
      email: 'ada@example.com',
      name: 'Ada',
      avatarUrl: 'https://a.example/x.png',
    });
    const [p] =
      await sql`select display_name, avatar_url, email, change_seq from public.profiles where id = ${id}`;
    expect(p).toMatchObject({
      display_name: 'Ada',
      avatar_url: 'https://a.example/x.png',
      email: 'ada@example.com',
    });
    expect(p!.change_seq).not.toBeNull();
  });

  it('allows two users with the same email', async () => {
    // auth.users is unique on email only where is_sso_user = false (R6)
    await createUser({ email: 'same@example.com' });
    await expect(
      createUser({ email: 'same@example.com', confirmed: false, ssoUser: true }),
    ).resolves.toBeTruthy();
  });

  it('creates the profile when GoTrue (supabase_auth_admin) inserts the user', async () => {
    // the deferred stamp fires at commit as supabase_auth_admin (R1)
    const id = await createUser({ asAuthAdmin: true });
    const [p] = await sql`select change_seq from public.profiles where id = ${id}`;
    expect(p!.change_seq).not.toBeNull();
  });

  it('refreshes display_name and avatar_url when auth metadata changes, with a higher change_seq', async () => {
    const id = await createUser({ name: 'Old' });
    const [before] = await sql`select change_seq from public.profiles where id = ${id}`;
    await sql`update auth.users set raw_user_meta_data = '{"full_name":"New"}' where id = ${id}`;
    const [after] =
      await sql`select display_name, change_seq from public.profiles where id = ${id}`;
    expect(after!.display_name).toBe('New');
    expect(BigInt(after!.change_seq)).toBeGreaterThan(BigInt(before!.change_seq));
  });

  it('falls back to the email local part when OAuth gives no name', async () => {
    const id = await createUser({ email: 'grace@example.com', name: '' });
    const [p] = await sql`select display_name from public.profiles where id = ${id}`;
    expect(p!.display_name).toBe('grace');
  });
});

describe('sync clock', () => {
  it('stamps change_seq in commit order, not write order', async () => {
    const [u1, u2] = [await createUser(), await createUser()];
    const a = await sql.reserve();
    const b = await sql.reserve();
    try {
      await a`begin`;
      await b`begin`;
      await a`update public.profiles set display_name = 'A' where id = ${u1}`; // A writes first
      await b`update public.profiles set display_name = 'B' where id = ${u2}`;
      await b`commit`; // B commits first
      await a`commit`;
    } finally {
      a.release();
      b.release();
    }
    const rows = await sql`select id, change_seq from public.profiles where id in (${u1}, ${u2})`;
    const seq = Object.fromEntries(rows.map((r) => [r.id, BigInt(r.change_seq)]));
    expect(seq[u2]!).toBeLessThan(seq[u1]!);
  });

  it('gives every row written in one transaction the same change_seq', async () => {
    const [u1, u2] = [await createUser(), await createUser()];
    await sql.begin((tx) => [
      tx`update public.profiles set display_name = 'X' where id = ${u1}`,
      tx`update public.profiles set display_name = 'Y' where id = ${u2}`,
    ]);
    const rows =
      await sql`select distinct change_seq from public.profiles where id in (${u1}, ${u2})`;
    expect(rows).toHaveLength(1);
  });

  it('denies authenticated users access to sync_clock', async () => {
    const id = await createUser();
    await expect(asUser(id, (tx) => tx`select * from public.sync_clock`)).rejects.toThrow(
      /permission denied/,
    );
  });
});
```

- [ ] **Step 5: Run the tests and watch them fail**

Run: `pnpm supabase start`, then `pnpm --filter @coauthor/db-tests test`
Expected: FAIL. Global setup reports that the database is behind, or that a function doesn't exist.

- [ ] **Step 6: Write migration 1** (`pnpm supabase migration new sync_foundation`)

Contents:

- **Extensions:**
  - `create extension if not exists citext with schema extensions`
  - `create extension if not exists pg_cron` (Supabase installs `pg_cron` into `pg_catalog`; follow the CLI's local image)
- **`_uuidv7()`:** take `extensions.gen_random_bytes(16)`, overlay bytes 0–5 with the big-endian millisecond Unix timestamp, set the version nibble to 7 and the variant bits to 10, then cast to uuid.
- **`_is_uuidv7(id)`:** `substr(id::text, 15, 1) = '7'`.
- **`sync_clock`:** as spec §4.1, seeded with one row.
- **Stamping.** This is the spec's "`_stamp` or equivalent". Use this algorithm:

  ```text
  _next_txn_seq(): v := current_setting('coauthor.txn_seq', true);
                   if v is null or v = '' then
                     update public.sync_clock set seq = seq + 1 returning seq into n;
                     perform set_config('coauthor.txn_seq', n::text, true);  -- txn-local
                     return n;
                   end if; return v::bigint;

  _clear_change_seq()   BEFORE INSERT OR UPDATE, FOR EACH ROW:
                   if current_setting('coauthor.stamping', true) = 'on' then return NEW; end if;
                   NEW.change_seq := null; return NEW;

  _stamp_change_seq(pk_col [, pk_col2])   AFTER INSERT OR UPDATE,
                   CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED, FOR EACH ROW:
                   if NEW.change_seq is not null then return null; end if;
                   perform set_config('coauthor.stamping', 'on', true);
                   execute format('update %I.%I set change_seq = $1 where (%s) = (%s)', ...pk from TG_ARGV...)
                     using _next_txn_seq(), <NEW pk values>;
                   perform set_config('coauthor.stamping', 'off', true);
                   return null;
  ```

  Deferred triggers run at commit, so the clock row lock is taken during commit and held only until commit ends. This gives commit order = `change_seq` order (spec §4.1). It also replaces the spec's "raise if null at commit" check, because every row is guaranteed to be stamped.

  `_next_txn_seq` and `_stamp_change_seq` are `security definer` with `search_path = ''` (R1). At commit they run as the committing role, which has no access to `sync_clock` or `update` on synced tables. `_clear_change_seq` touches no tables, so it can stay invoker.

- **`profiles`:**
  - DDL as spec §4.2, with `change_seq bigint` nullable.
  - Attach both triggers with `_stamp_change_seq('id')`.
  - Enable RLS, with no policies yet.
- **Auth triggers.** Function `public._sync_profile_from_auth()`, `security definer`, runs after insert and after update of `email, raw_user_meta_data` on `auth.users`. It upserts the profile:
  - `display_name = coalesce(nullif(meta->>'full_name',''), nullif(meta->>'name',''), nullif(meta->>'user_name',''), split_part(email,'@',1))`
  - `avatar_url = meta->>'avatar_url'`
  - `email`
- **Privileges:**
  - `revoke all on public.sync_clock, public.profiles from anon, authenticated`
  - `revoke execute on all functions in schema public from public, anon, authenticated`
  - Change the defaults so that later objects start closed:
    - `alter default privileges for role postgres revoke execute on functions from public`: the **global** form, because a per-schema revoke cannot remove a global default (R3)
    - `alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated`
    - `alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated`
    - `service_role` keeps its Supabase per-schema defaults (verified)
  - Later migrations then only `grant` what they mean to expose. Task 8's audit catches anything that slips through.

- [ ] **Step 7: Reset and run the tests**

Run: `pnpm supabase db reset`, then `pnpm --filter @coauthor/db-tests test`
Expected: all `foundation.test.ts` tests PASS.

- [ ] **Step 8: Check the fast-fail messages**

Run `pnpm supabase stop`, then `pnpm --filter @coauthor/db-tests test`. Expected: it fails with the "Run: pnpm supabase start" message. Run `pnpm supabase start` to bring the database back.

- [ ] **Step 9: Update `CLAUDE.md` and run the full checks**

Add the testing note listed under Files. Then run `pnpm format:check && pnpm typecheck && pnpm lint && pnpm test`. Expected: all pass.

- [ ] **Step 10: Commit**

```bash
git add -A && git commit -m "feat(db): sync clock, stamping triggers, profiles, db test harness"
```

---

### Task 2: Documents, access grants, owner rule, role helpers, RLS

**Files:**

- Create: `supabase/migrations/<ts>_documents_and_grants.sql`
- Create: `packages/db-tests/src/grants.test.ts`
- Modify: `packages/db-tests/src/harness.ts` (add `seedDocument`)

**Interfaces:**

- Consumes: the stamping triggers, `_is_uuidv7`, `_uuidv7`, and `profiles` from Task 1.
- Produces (SQL):
  - tables `documents`, `access_grants`, `document_user_state`, defined exactly as spec §4.3–4.5, with these changes:
    - `change_seq` is nullable, with both stamping triggers attached;
    - `access_grants.source_link_id` has no FK yet (Task 7 adds it);
    - `CHECK (public._is_uuidv7(id))` on `documents` and `access_grants`;
    - all indexes from the spec, including `access_grants_one_owner`.
  - `role_rank(text) returns int`
  - `effective_role(p_user uuid, p_resource_type text, p_resource_id uuid) returns text`
  - `has_role(p_user uuid, p_resource_type text, p_resource_id uuid, p_min text) returns boolean`
  - schema `private`, with the RLS helpers (R2), all `stable security definer`, `search_path = ''`, and `execute` granted to `authenticated`:
    - `private.can_view_document(p_id uuid) returns boolean`: `public.has_role((select auth.uid()), 'document', p_id, 'viewer')`
    - `private.shares_document_with(p_other uuid) returns boolean`: true when the caller and `p_other` both hold a live grant on a common document
  - the constraint trigger `access_grants_owner_check`
  - the `access_changed` notify triggers
- Produces (harness):
  - `seedDocument(ownerId: string, opts?: { title?: string }): Promise<{ docId: string; ownerGrantId: string }>`
  - Inserts directly as superuser in one transaction: a document plus its owner grant (`granted_by = ownerId`).
  - Later tasks use it to arrange state without going through `apply_mutations`.

- [ ] **Step 1: Write the failing tests in `grants.test.ts`**

Each test arranges state with `seedDocument`, `createUser`, and direct superuser inserts of grants, then asserts:

- `it('allows at most one live owner grant per document')`: inserting a second live `role='owner'` grant throws a unique violation on `access_grants_one_owner`.
- `it('rejects a non-purged document with no owner grant at commit')`: `sql.begin` inserting a document without a grant rejects with the owner-check trigger's message (`/exactly one owner/`).
- `it('accepts a purged document with no live owner grant')`: set `purged_at`, then revoke the owner grant in the same transaction. The transaction resolves.
- `it('rejects a grant whose document does not exist')`: inserting a grant with a random `resource_id` throws `/document .* does not exist/`.
- `it('rejects non-uuidv7 ids')`: inserting a document with `gen_random_uuid()` throws a check violation.
- `it('computes effective_role from live grants only')`: the owner gets `'owner'`; an editor grant gets `'editor'`; after `revoked_at = now()` it's `null`; a stranger gets `null`.
- `it('has_role compares by rank')`: `has_role(editor, …, 'commenter')` is true and `has_role(viewer, …, 'commenter')` is false.
- `it('RLS: collaborators see the document and all its grants; strangers see nothing')`:
  - `asUser(editor)` selecting `documents` returns 1 row, and `access_grants` for the doc returns 2 rows;
  - `asUser(stranger)` returns 0 and 0.
- `it('RLS: profiles visible to self and co-collaborators only')`:
  - the editor sees their own and the owner's profiles;
  - the stranger sees only their own.
- `it('RLS: document_user_state rows are visible only to their user')`
- `it('RLS: authenticated cannot insert, update or delete any of the three tables')`: each attempt throws `/permission denied/`.
- `it('authenticated cannot call has_role or effective_role directly')`: both throw `/permission denied/` (R2).
- `it('notifies access_changed when a grant changes or a document is trashed, purged or restored')`:
  - `await sql.listen('access_changed', cb)`, then change a role, set `deleted_at`, and clear it;
  - `cb` receives the document ID 3 times;
  - updating only `title` sends **no** notification.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `pnpm --filter @coauthor/db-tests test -- grants`
Expected: FAIL (relations don't exist).

- [ ] **Step 3: Write migration 2** (`pnpm supabase migration new documents_and_grants`)

Contents:

- **Tables and indexes** as described in Interfaces.
- **Resource check:** a trigger on `access_grants` (before insert or update of `resource_type`, `resource_id`) raises `document % does not exist` when no `documents` row exists.
- **Owner check** (`access_grants_owner_check`):
  - a constraint trigger, `deferrable initially deferred`, after insert, update, or delete on `access_grants`;
  - plus a matching one on `documents` after insert, so that creating a document without a grant is caught;
  - for each affected `resource_id` whose document has `purged_at is null`, it counts live owner grants and raises `document % must have exactly one owner` unless the count is 1.
  - The owner-check and resource-check trigger functions are `security definer` (R1). Under the caller's role, RLS would hide the owner grant from someone who just left, and the check would fail.
  - Name both triggers so `set constraints access_grants_owner_check, documents_owner_check immediate` can address them (Task 4 relies on this).
- **Role helpers:**
  - `role_rank`: `case` mapping viewer→1, commenter→2, editor→3, owner→4, anything else → null. `immutable`.
  - `effective_role`: `stable security definer`; reads the live grant for (`'user'`, `p_user`).
  - `has_role`: `coalesce(role_rank(effective_role(...)) >= role_rank(p_min), false)`.
- **RLS policies** (`select` only, `to authenticated`), following spec §4.11. They call only `private` helpers (R2), because `has_role` is not executable by `authenticated`:
  - `documents`: `private.can_view_document(id)`
  - `access_grants`: `principal_id = (select auth.uid()) or private.can_view_document(resource_id)`
  - `document_user_state`: `user_id = (select auth.uid())`
  - `profiles`: `id = (select auth.uid()) or private.shares_document_with(id)`
- **Table privileges:** `grant select` on these four tables to `authenticated`. Revoke everything else from `anon` and `authenticated`.
- **Notify triggers:** after insert, update, or delete on `access_grants`, after update of `deleted_at, purged_at` on `documents` (only when the value changed), call `pg_notify('access_changed', resource_id::text)`. Skip it when `coauthor.stamping = 'on'`, so the stamping update doesn't notify twice.
- **Function privileges:** revoke `execute` from `public`, `anon`, `authenticated` on every new `public` function. `effective_role` and `has_role` stay callable by `postgres` and `service_role` only, which the Hocuspocus server uses. `grant usage on schema private to authenticated`, plus `execute` on the two `private` helpers.

- [ ] **Step 4: Reset and run the tests**

Run: `pnpm supabase db reset && pnpm --filter @coauthor/db-tests test`
Expected: PASS, with Task 1's tests still green.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(db): documents, access grants, owner rule, role helpers, RLS"
```

---

### Task 3: Document content storage

**Files:**

- Create: `supabase/migrations/<ts>_document_content.sql`
- Create: `packages/db-tests/src/content.test.ts`

**Interfaces:**

- Consumes: `documents` and `seedDocument` from Task 2.
- Produces (SQL), for the Hocuspocus server plan:
  - `store_document_content(p_document_id uuid, p_kind text, p_state bytea) returns boolean`
    - true if a row was written
    - one `insert … select … where exists (live document) on conflict (document_id, kind) do update`
    - when `p_kind = 'content'` and it wrote a row, it calls `touch_content_edited`
  - `fetch_document_content(p_document_id uuid, p_kind text) returns bytea`
    - returns the state for live and trashed documents
    - returns null for purged or missing ones
  - `touch_content_edited(p_document_id uuid) returns void`, as spec §4.3:
    - only for live documents
    - only when `content_edited_at` is null or older than `interval '15 minutes'`
    - never bumps `version`
    - stamping happens through the trigger
  - All three: `security definer`, with `execute` granted only to `service_role` (and `postgres`).

- [ ] **Step 1: Write the failing tests in `content.test.ts`**

```ts
it('stores and fetches content for a live document', async () => {
  const owner = await createUser();
  const { docId } = await seedDocument(owner);
  const state = Buffer.from([1, 2, 3]);
  const [w] =
    await sql`select public.store_document_content(${docId}, 'content', ${state}) as wrote`;
  expect(w!.wrote).toBe(true);
  const [r] = await sql`select public.fetch_document_content(${docId}, 'content') as s`;
  expect(Buffer.from(r!.s)).toEqual(state);
});
```

Further tests:

- `it('writes nothing for a trashed or purged document but still fetches a trashed one')`
- `it('fetches null for a purged or missing document')`
- `it('sets content_edited_at on the first content store, without bumping version')`: `version` stays at 1 and `change_seq` increases.
- `it('throttles content_edited_at to once per 15 minutes')`: store twice and `content_edited_at` is unchanged. Then, as superuser, set it to `now() - interval '16 minutes'`, store again, and it advances.
- `it('does not touch content_edited_at for a comments store')`
- `it('does not notify access_changed on a content store')`
- `it('denies authenticated users the table and the three functions')`: `asUser(owner)` selecting `document_content`, and calling each function, throws `/permission denied/`.

- [ ] **Step 2: Run and watch them fail.** Run: `pnpm --filter @coauthor/db-tests test -- content`. Expected: FAIL.

- [ ] **Step 3: Write migration 3** (`document_content`)

- Table as spec §4.6, with RLS enabled and no policies.
- `revoke all` from `anon` and `authenticated`.
- The three functions as described in Interfaces.

- [ ] **Step 4: Reset and run all DB tests.** Expected: PASS.

- [ ] **Step 5: Commit** with message `feat(db): document content storage with live-only writes and last-edited throttle`.

---

### Task 4: `apply_mutations` dispatcher, document and personal-state ops

**Files:**

- Create: `supabase/migrations/<ts>_apply_mutations.sql`
- Create: `packages/db-tests/src/mutations.ts` (helper), `packages/db-tests/src/mutations-documents.test.ts`

**Interfaces:**

- Consumes: Tasks 1–3, and the owner-check constraint names from Task 2.
- Produces (SQL):
  - `applied_mutations` as spec §4.9, with RLS on and no grants.
  - `mutation_ops(op text primary key, fn regproc not null)`: a registry. Later migrations insert rows into it.
  - `apply_mutations(p_batch jsonb) returns jsonb`: `security definer`, executable by `authenticated`.
  - Op functions, all with the signature `(p_user uuid, p_payload jsonb, p_base_version int) returns jsonb`:
    - `_m_document_create`, `_m_document_update`, `_m_document_trash`, `_m_document_restore`
    - `_m_user_state_set`, `_m_user_state_touch`
- Produces (harness, `mutations.ts`):

  ```ts
  export type MutationInput = {
    mutationId: string;
    op: string;
    payload: Record<string, unknown>;
    baseVersion: number | null;
  };
  export type MutationResult = {
    mutationId: string;
    status: 'applied' | 'rejected';
    reason?: 'forbidden' | 'not_found' | 'trashed' | 'purged' | 'owner_rule' | 'invalid';
    row: Record<string, unknown> | null;
  };
  export function applyAs(userId: string, batch: MutationInput[]): Promise<MutationResult[]>; // asUser + select public.apply_mutations($1)
  export function mutation(
    op: string,
    payload: Record<string, unknown>,
    baseVersion?: number | null,
  ): Promise<MutationInput>; // fills mutationId with newId()
  ```

- **Batch wire format:** a JSON array of `{ mutationId, op, payload, baseVersion }` in. A JSON array of `MutationResult`s out, in the same order. Inside SQL the keys are snake_case (`mutation_id`, `base_version`). `applyAs` converts them.

- [ ] **Step 1: Write the failing tests in `mutations-documents.test.ts`**

```ts
it('document.create inserts the document and the caller as owner, returning the document row', async () => {
  const me = await createUser();
  const [docId, grantId] = [await newId(), await newId()];
  const [res] = await applyAs(me, [
    await mutation('document.create', {
      id: docId,
      title: 'Plan',
      allowCopies: true,
      ownerGrantId: grantId,
    }),
  ]);
  expect(res).toMatchObject({
    status: 'applied',
    row: { id: docId, title: 'Plan', allow_copies: true, version: 1 },
  });
  const [g] =
    await sql`select id, role, principal_id from public.access_grants where resource_id = ${docId}`;
  expect(g).toEqual({ id: grantId, role: 'owner', principal_id: me });
});
```

Further tests:

- `it('replaying a mutationId returns the stored result without re-applying')`: replaying a `document.update` doesn't bump `version` a second time, and both results are equal.
- `it('replaying another user's mutationId is rejected invalid and reveals nothing')`: `row` is `null`, and the stored result is unchanged (R5).
- `it('commits as authenticated: applied rows are stamped with change_seq after commit')`: the result's `row.change_seq` is `null` (R12), and after commit the row in the table has a non-null `change_seq` (R1).
- `it('applied changes set updated_at')` (R11)
- `it('document.create replayed after applied_mutations pruning returns applied with the current row')`: delete the `applied_mutations` row as superuser, then replay.
- `it('document.create by someone whose ownerGrantId differs on an existing id is rejected invalid')`
- `it('document.update: editor may rename, viewer may not; only the owner may change allowCopies')`: the viewer gets `forbidden`, and an editor's `allowCopies` patch gets `forbidden`.
- `it('document.update applies per-field last-write-wins even when baseVersion is stale, and bumps version')`
- `it('document.update rejects a title over 500 characters as invalid')`
- `it('document.trash and document.restore are owner-only and set/clear deleted_at and deleted_by')`
- `it('updates to a trashed document are rejected with trashed')`
- `it('returns rejected with the current row, or null when the caller cannot see it')`: a stranger's update returns `forbidden` with `row: null`.
- `it('userState.set merges starred/archived by *_changed_at')`: an older `starredChangedAt` doesn't overwrite a newer one.
- `it('userState.touch keeps the greatest last_opened_at')`
- `it('userState ops require a live grant')`: a stranger gets `forbidden`.
- `it('an unknown op or malformed payload is rejected invalid without aborting the batch')`: `[valid, {op:'nope'}, valid]` gives `[applied, rejected invalid, applied]`.

- [ ] **Step 2: Run and watch them fail.** Run: `pnpm --filter @coauthor/db-tests test -- mutations-documents`. Expected: FAIL.

- [ ] **Step 3: Write migration 4** (`apply_mutations`)

The dispatcher is the one algorithm this task determines. For each element of `p_batch`, in order:

```text
if exists applied_mutations where mutation_id = m.mutation_id:
  if its user_id <> auth.uid(): append rejected 'invalid' with row null (R5); continue   -- never the stored result
  append stored result; continue
fn := (select fn from mutation_ops where op = m.op); if null → result := rejected 'invalid'
else begin  -- PL/pgSQL block = savepoint
       execute format('select %s($1,$2,$3)', fn) into result using auth.uid(), m.payload, m.base_version;
       set constraints public.access_grants_owner_check, public.documents_owner_check immediate;
       set constraints public.access_grants_owner_check, public.documents_owner_check deferred;
     exception
       when raise_exception with message like '%exactly one owner%' → result := rejected 'owner_rule'
       when unique_violation with constraint_name = 'access_grants_one_owner' → result := rejected 'owner_rule'  (R8)
       when others → result := rejected 'invalid'; raise warning with sqlstate and sqlerrm, so real bugs show in the logs
     end;
insert into applied_mutations (mutation_id, user_id, result) values (...)
append result
```

- `auth.uid()` null means anonymous: raise `forbidden` for the whole call.
- Op functions return `{status, reason?, row}`. The dispatcher adds `mutation_id`.
- Rejected results include the current row when the caller can see it (`has_role(p_user, …, 'viewer')`), else `null`. For `userState` ops, include the caller's state row.
- Op rules follow spec §6.2 and §6.3. `version` is incremented explicitly on applied metadata changes (`version = version + 1`), and `updated_at = now()` is set (R11).
- Returned rows have `change_seq = null`, because stamping happens at commit (R12). Document this in a comment on `apply_mutations`.
- `document.create`:
  - payload IDs must pass `_is_uuidv7`, else `invalid`;
  - inserts the document, then the owner grant with `granted_by = p_user`;
  - if the document ID already exists with a live owner grant whose `id = ownerGrantId` and `principal_id = p_user`, it returns `applied` with the current row;
  - if the ID exists otherwise, it's rejected `invalid`.
- Register every op in `mutation_ops`.
- `grant execute on function apply_mutations(jsonb) to authenticated`; nothing else.

- [ ] **Step 4: Reset and run all DB tests.** Expected: PASS.

- [ ] **Step 5: Commit** with message `feat(db): apply_mutations dispatcher with document and personal-state ops`.

---

### Task 5: Grant ops, ownership transfer, purge

**Files:**

- Create: `supabase/migrations/<ts>_grant_mutations_purge.sql`
- Create: `packages/db-tests/src/mutations-grants.test.ts`

**Interfaces:**

- Consumes: the `mutation_ops` registry, the op-function signature, and `applyAs`/`mutation` from Task 4.
- Produces (SQL):
  - op functions `_m_grant_set`, `_m_grant_revoke`, `_m_grant_leave`, `_m_grant_transfer_ownership`, `_m_document_purge`, registered as `grant.set`, `grant.revoke`, `grant.leave`, `grant.transferOwnership`, `document.purge`;
  - `purge_document(p_document_id uuid) returns void`: internal, executable only by `postgres`/`service_role`, and used by Task 8's job.
- Rows returned by grant ops: the affected grant row. For `transferOwnership`, the **target's** new owner grant.

- [ ] **Step 1: Write the failing tests in `mutations-grants.test.ts`**

- `it('grant.set by the owner creates a grant with the client id, and revives a revoked row keeping its server id')`: after a revoke, `grant.set` with a new client `id` returns the original row's `id` and a cleared `revoked_at`.
- `it('grant.set rejects role owner, a target who is the owner, and non-owner callers')`: these get `owner_rule`, `owner_rule`, and `forbidden`.
- `it('grant.set on a link-sourced grant clears source_link_id')`: set `source_link_id` as superuser first.
- `it('grant.revoke sets revoked_at and deletes that user's document_user_state')`
- `it('grant.revoke of the owner is rejected owner_rule')`
- `it('grant.leave works for viewer, commenter and editor and is rejected owner_rule for the owner')`
- `it('grant.transferOwnership demotes the caller to editor and promotes the target, clearing its source_link_id')`
- `it('grant.transferOwnership is rejected when the target has no live grant, or the document is trashed')`: these get `invalid` and `trashed`.
- `it('a batch [valid, owner-rule violation, valid] applies both valid mutations')`. This is Review Focus 3. Ops reject owner-rule cases before writing, so this test must reach the **trigger backstop** (R8):
  - As superuser, create `public._m_test_break_owner(uuid, jsonb, int)`. It sets `revoked_at = now()` on the payload document's owner grant and returns `{status:'applied', row:null}`. Register it as op `test.breakOwner`.
  - Send the batch `[grant.set editor, test.breakOwner, userState.touch]`. Expect `[applied, rejected owner_rule, applied]`, both valid writes persisted, and the owner grant still live.
  - In `finally`, delete the registry row and drop the function, so the Task 8 audit never sees it.
- `it('grant.set to a principal with no profile is rejected invalid')` (R10)
- `it('document.purge requires the owner and a trashed document')`: a live document gets `invalid` (message `not trashed`); an editor gets `forbidden`.
- `it('purge_document tombstones the document and removes content, grants, personal state, links and invites')`:
  - `purged_at` is set and `title = ''`;
  - `document_content` has 0 rows;
  - all grants are revoked;
  - `document_user_state` has 0 rows;
  - every touched row shares one new `change_seq`.
  - (Links and invites are asserted in Task 7, once those tables exist.)
- `it('purge notifies access_changed once for the document')`

- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.

- [ ] **Step 3: Write migration 5** (`grant_mutations_purge`)

Follow spec §6.2. The transfer demotes before it promotes, because `access_grants_one_owner` can't be deferred.

`purge_document` runs in this order:

1. set `purged_at = now()`, `title = ''`
2. delete `document_content`
3. revoke all grants
4. delete `document_user_state`
5. a guarded `update` of `share_links`/`invites` if those tables exist (`to_regclass`); Task 7 replaces this guard with direct statements via `create or replace`

`purge_document` does not bump `version` (it's a tombstone, not a metadata edit). `_m_document_purge` does bump `version`.

- [ ] **Step 4: Reset and run all DB tests.** Expected: PASS.

- [ ] **Step 5: Commit** with message `feat(db): grant ops, ownership transfer, purge`.

---

### Task 6: `pull_changes` and the sync horizon

**Files:**

- Create: `supabase/migrations/<ts>_pull_changes.sql`
- Create: `packages/db-tests/src/pull.test.ts`
- Modify: `packages/db-tests/src/mutations.ts` (add `pullAs`)

**Interfaces:**

- Consumes: everything above.
- Produces (SQL):
  - `sync_horizon(id boolean primary key default true check (id), seq bigint not null default 0)`, seeded, with RLS on and no grants.
  - `pull_changes(p_cursor bigint, p_limit int default 500) returns jsonb`: `security definer`, executable by `authenticated`. It returns either:

    ```
    { "documents": [row…], "grants": [row…], "user_state": [row…], "profiles": [row…],
      "removed": [uuid…], "cursor": <bigint>, "has_more": <bool> }
    ```

    or `{ "reset_required": true }`.

- Produces (harness): `pullAs(userId: string, cursor: number | bigint, limit?: number): Promise<PullResult>`, plus `pullAllAs(userId, cursor)`, which loops until `has_more` is false and returns the merged pages and the final cursor.

- [ ] **Step 1: Write the failing tests in `pull.test.ts`**

Each test runs the actions, then pulls from the cursor taken before them:

- `it('a full pull from 0 returns the caller's documents, all their grants, own state and collaborators' profiles')`
- `it('a new share sends the full document and all its grants even though their change_seq is older than the cursor')`
- `it('sends the profile of a newly added collaborator even if the profile change_seq is older than the cursor')`
- `it('a revoke puts the document in removed for the revoked user, and sends the revoked grant')`
- `it('leave puts the document in removed for the leaver')`
- `it('trash sends the document row with deleted_at; restore sends it cleared')`
- `it('purge puts the document in removed for every former collaborator')`
- `it('ownership transfer sends both changed grants to every collaborator')`
- `it('own document_user_state changes are sent; other users' are not')`
- `it('never returns rows of documents the caller has no grant on')`
- `it('pages never split rows that share one change_seq')`. This is Review Focus 4: one transaction stamps 3 rows; `pullAs(user, cursor, 1)` returns all 3 in one page, and the next page has none of them.
- `it('pages with has_more and a cursor reach the same result as one big pull')`: compare `pullAllAs` with limit 2 against limit 10000.
- `it('returns reset_required when the cursor is below sync_horizon, but not for cursor 0')`
- `it('returns the input cursor unchanged when nothing is new')`
- `it('a collaborator renaming themselves reaches the client even when nothing else changed')`: with no other writes, `pullAs` from the cursor before the rename returns the new profile and advances the cursor past it (R4).

- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.

- [ ] **Step 3: Write migration 6** (`pull_changes`)

Implement rules 1–5 from spec §6.4 for `auth.uid()`. Paging:

```text
if p_cursor > 0 and p_cursor < (select seq from sync_horizon) → return {reset_required: true}
candidates := every row visible under rules 1, 3, 4, 5 (own grants incl. revoked; documents and grants
              on documents with a live grant incl. trashed and purged tombstones; own user state;
              own profile and profiles of users sharing a live grant (R4))
              with change_seq > p_cursor
upper := sort candidate rows by change_seq; take the change_seq of row number p_limit
         (or of the last row if fewer); the page then takes every candidate row with change_seq = upper too
page  := candidates with change_seq <= upper
extras:
  rule 2 → for own live grants in page: full document row + all grants on it
  rule 5 → profiles of every principal of every grant in page or extras, regardless of change_seq
removed := document ids of own revoked grants in page ∪ purged documents in page
cursor  := coalesce(upper, p_cursor); has_more := exists candidate with change_seq > upper
```

Deduplicate rows by primary key across the page and the extras.

- [ ] **Step 4: Reset and run all DB tests.** Expected: PASS.

- [ ] **Step 5: Commit** with message `feat(db): pull_changes with seq-group paging and sync horizon`.

---

### Task 7: Sharing RPCs (invites, share links, search, copy authorization)

**Files:**

- Create: `supabase/migrations/<ts>_sharing_rpcs.sql`
- Create: `packages/db-tests/src/sharing.test.ts`

**Interfaces:**

- Consumes: Tasks 2, 5, and 6 (`pullAs`, to prove redeemed grants reach the client).
- Produces (SQL), all `security definer` and executable by `authenticated` only:
  - tables `invites` and `share_links`, as spec §4.7–4.8, with RLS select policies for the resource's owner via `private.is_resource_owner(resource_type, resource_id)` (R2);
  - `share_links` is granted column-level `select (id, resource_type, resource_id, role, created_by, created_at, expires_at, revoked_at)` to `authenticated`, never `token_hash` (R9). `invites` gets a plain table `select`.
  - `alter table access_grants add constraint … foreign key (source_link_id) references share_links(id)`;
  - `search_profiles(p_query text) returns setof jsonb`:
    - columns `id`, `display_name`, `email`, `avatar_url`;
    - at most 10 results;
    - name and partial-email matches only among users sharing a document with the caller;
    - an exact email match (case-insensitive) is returned for anyone, and may be several profiles;
    - never returns the caller.
  - `create_invite(p_resource_id uuid, p_email citext, p_role text) returns jsonb`, returning one of:
    - `{ kind: 'grant', grant_id }` when exactly one profile with a confirmed email matches (the grant is created directly);
    - `{ kind: 'invite', invite_id }` when none matches;
    - rejected with `ambiguous_email` when several match **(call: the owner then picks from `search_profiles` and uses `grant.set`)**.
    - Owner only. `p_role` must be viewer, commenter, or editor.
    - The single match is the owner → rejected `owner_rule`. The match already has a grant → its role is set and a revoked row revived, like `grant.set` (R10). Grants created here use `public._uuidv7()`.
    - When there is no match and an invite for (resource, email) already exists, revive it: clear `revoked_at` and `accepted_*`, reset `expires_at`, and set the new role (R10).
  - `revoke_invite(p_invite_id uuid) returns void` and `list_invites(p_resource_id uuid) returns setof jsonb`
  - `accept_pending_invites() returns int`: the number of grants created; matches only `auth.users.email_confirmed_at is not null`.
  - `create_share_link(p_resource_id uuid, p_role text, p_expires_at timestamptz default null) returns text`:
    - the raw token is base64url of `extensions.gen_random_bytes(32)`;
    - the table stores `extensions.digest(token, 'sha256')`.
  - `revoke_share_link(p_link_id uuid) returns void`: also revokes every live grant with that `source_link_id`.
  - `list_share_links(p_resource_id uuid) returns setof jsonb`: never includes `token_hash`.
  - `redeem_share_link(p_token text) returns uuid`:
    - returns the document ID;
    - creates a grant, or upgrades one (never downgrades), with `source_link_id`;
    - rejected for a revoked or expired link, or a trashed or purged document.
  - `authorize_copy(p_source_id uuid) returns boolean`
  - `purge_document` replaced via `create or replace` to revoke links and invites directly (the Task 5 guard goes away).
- **Error convention for these RPCs:** raise with `errcode = 'P0001'` and the message set to one of the reason codes (`forbidden`, `not_found`, `trashed`, `purged`, `invalid`, `ambiguous_email`).

- [ ] **Step 1: Write the failing tests in `sharing.test.ts`**

- `it('create_invite grants directly when one confirmed profile matches the email')`
- `it('create_invite stores an invite when no profile matches, and accept_pending_invites converts it at sign-in')`: create the user later with that email, then call `asUser(newUser, accept_pending_invites)`. It returns 1, and `pullAs` shows the document.
- `it('accept_pending_invites ignores invites for an unconfirmed email and expired invites')`
- `it('create_invite rejects the owner role, non-owners, and ambiguous emails')`
- `it('create_invite for the owner's own email is rejected owner_rule; for an existing collaborator it changes their role')` (R10)
- `it('authenticated can select share_links columns but not token_hash')` (R9)
- `it('share link: create returns a token once; list never exposes token_hash')`
- `it('redeem_share_link creates a link-sourced grant, upgrades a lower role, never downgrades')`
- `it('redeem_share_link rejects revoked, expired, trashed-document and purged-document links')`
- `it('revoke_share_link revokes link-sourced grants but not ones the owner has since changed')`
- `it('purge revokes the document's share links and invites')`
- `it('search_profiles: exact email finds strangers (several if duplicated); names only match co-collaborators; max 10')`
- `it('authorize_copy: true for collaborators when allow_copies, owner-only when not, false for trashed documents and strangers')`
- `it('invites and share_links are visible only to the resource owner via RLS')`

- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.

- [ ] **Step 3: Write migration 7** (`sharing_rpcs`) as described in Interfaces.

- [ ] **Step 4: Reset and run all DB tests.** Expected: PASS.

- [ ] **Step 5: Commit** with message `feat(db): invites, share links, profile search, copy authorization`.

---

### Task 8: Scheduled jobs and privileges audit

**Files:**

- Create: `supabase/migrations/<ts>_scheduled_jobs.sql`
- Create: `packages/db-tests/src/jobs.test.ts`, `packages/db-tests/src/privileges.test.ts`

**Interfaces:**

- Consumes: `purge_document` (Tasks 5 and 7) and `sync_horizon` (Task 6).
- Produces (SQL), all internal, with no `authenticated` execute:
  - `purge_expired_trash() returns int`: calls `purge_document` for every document with `deleted_at < now() - interval '30 days' and purged_at is null`; returns the count.
  - `cleanup_tombstones(p_retention interval default interval '180 days') returns int`:
    - hard-deletes revoked grants with `revoked_at < now() - p_retention`;
    - hard-deletes purged documents with `purged_at < now() - p_retention`, together with any of their remaining grants;
    - deletes `applied_mutations` older than `p_retention`;
    - raises `sync_horizon.seq` to the greatest `change_seq` among the deleted grant and document rows (never lowers it);
    - returns the number of rows deleted.
  - `pg_cron` jobs:
    - `cron.schedule('coauthor-purge-expired-trash', '15 3 * * *', 'select public.purge_expired_trash()')`
    - `cron.schedule('coauthor-cleanup-tombstones', '45 3 * * *', 'select public.cleanup_tombstones()')`

- [ ] **Step 1: Write the failing tests in `jobs.test.ts`**

- `it('purge_expired_trash purges documents trashed over 30 days ago and leaves newer trash alone')`: backdate `deleted_at` as superuser.
- `it('cleanup_tombstones deletes old tombstones and applied_mutations and raises sync_horizon')`
- `it('cleanup_tombstones never lowers sync_horizon')`
- `it('after cleanup, a pull from a cursor below the horizon returns reset_required')`
- `it('registers both pg_cron jobs with their schedules')`: `select jobname, schedule from cron.job` contains both.

- [ ] **Step 2: Write the failing audit in `privileges.test.ts`**. This is Review Focus 2.

```ts
const RPCS = [
  'apply_mutations',
  'pull_changes',
  'search_profiles',
  'create_invite',
  'revoke_invite',
  'list_invites',
  'accept_pending_invites',
  'create_share_link',
  'revoke_share_link',
  'list_share_links',
  'redeem_share_link',
  'authorize_copy',
];
const SELECTABLE = [
  'profiles',
  'documents',
  'access_grants',
  'document_user_state',
  'invites',
  'share_links',
];

it('authenticated may execute exactly the public RPCs, anon none', async () => {
  const rows = await sql`
    select p.proname,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
           has_function_privilege('anon', p.oid, 'execute') as anon_exec
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'`;
  for (const r of rows) {
    expect.soft(r.anon_exec, `anon can execute ${r.proname}`).toBe(false);
    expect
      .soft(r.auth_exec, `authenticated execute on ${r.proname}`)
      .toBe(RPCS.includes(r.proname));
  }
});
```

Further tests:

- `it('every public table has RLS enabled')`
- `it('in schema private, authenticated may execute exactly the RLS helpers, anon none')`: the allowlist is `can_view_document`, `shares_document_with`, `is_resource_owner` (R2).
- `it('anon may execute no function created by postgres in any non-system schema')`: this catches a regression of the global default revoke (R3).
- `it('authenticated has select only on the allowed tables and no insert/update/delete anywhere')`: via `has_table_privilege`. For `share_links`, check `has_column_privilege` and assert that `token_hash` is not selectable (R9).
- `it('anon has no privileges on any public table')`

- [ ] **Step 3: Run and watch them fail.** `jobs` should fail. If `privileges` already passes, keep it: it guards against regressions. Record in the ledger that it was green on the first run.

- [ ] **Step 4: Write migration 8** (`scheduled_jobs`), fixing any grant the audit exposes, by `revoke` in this migration.

- [ ] **Step 5: Reset and run everything**

Run: `pnpm supabase db reset && pnpm format:check && pnpm typecheck && pnpm lint && pnpm test`
Expected: all pass.

- [ ] **Step 6: Commit** with message `feat(db): scheduled purge and tombstone cleanup, privileges audit`.

When finishing, report:

- the eight migrations, which the maintainer must push to any hosted project themselves when one exists;
- the exact versions of `postgres` and `@types/node`;
- every ruling.
