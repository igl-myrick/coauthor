# The server's role through the shared pooler: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the server's queries run as `collab_server` whichever role it logs in as, and the server refuses to start if they can't.

**Architecture:** a migration lets `postgres` switch to `collab_server`. One helper, `asCollabServer`, runs each database call in a transaction that begins with `set local role collab_server`. A startup check runs `select current_user` through the helper and requires `collab_server`.

**Tech Stack:** TypeScript, postgres.js, Vitest, local Supabase (Postgres 17).

**Spec:** `docs/superpowers/specs/2026-12-11-collab-server-role-switch-design.md` (approved by the maintainer, 2026-12-11).

## Global Constraints

- **Migration (notice given in the spec):** `supabase/migrations/20261211000100_postgres_may_set_collab_server.sql`. Its whole body is `grant collab_server to postgres with inherit false, set true;` plus a header comment. Never `supabase db push`. The maintainer pushes it before advancing `production`.
- **No query may fall through to the login role.** If `set local role` fails, the call fails.
- **Error messages never carry the connection string.** Copy only the message and code from a postgres error, as `database-check.ts` does.
- **No new dependencies.**
- **Tests need the migration applied locally.** Run `corepack pnpm supabase db reset` once, after Task 1's migration exists.
- **Definition of done:** `corepack pnpm typecheck && corepack pnpm lint && corepack pnpm test && corepack pnpm format:check`.

## Review Focus

1. **The role leaking past its call.** A pooled connection is used again after `asCollabServer` returns, or after its callback throws. It must be the login role again. Task 1 tests both cases.
2. **A failed switch running the work anyway.** If the login role lacks the grant, the callback must not run at all. Task 1 tests that it doesn't.
3. **Startup with a role that can't switch.** The server must fail before listening, and the port must stay closed. Task 2 tests this.
4. **Hocuspocus's debounced store during shutdown.** `storeState` now runs inside a transaction, and `destroy` must still flush it before `sql.end()`. The existing server tests cover the flush; Task 1 reruns them.
5. **The error message.** It names the role it got, or the Postgres message, and never the URL. Task 2 asserts this.

---

### Task 1: The grant and `asCollabServer`

**Files:**

- Create: `supabase/migrations/20261211000100_postgres_may_set_collab_server.sql`
- Create: `apps/server/src/server-role.ts`
- Create: `apps/server/src/server-role.test.ts`
- Modify: `apps/server/src/access.ts` (`checkAccess`'s `sql` parameter type)
- Modify: `apps/server/src/storage.ts` (`fetchState`'s and `storeState`'s `sql` parameter types)
- Modify: `apps/server/src/server.ts` (the three call sites in `onAuthenticate` and the `Database` extension)
- Modify: `apps/server/src/access.test.ts` (calls go through the helper)

**Interfaces:**

- Produces: `export const SERVER_ROLE = 'collab_server'`
- Produces: `export async function asCollabServer<T>(sql: postgres.Sql, run: (tx: postgres.TransactionSql) => Promise<T>): Promise<T>`. It wraps `sql.begin`, runs `set local role collab_server` first, then calls `run(tx)`.
- Changes: `checkAccess(sql: postgres.TransactionSql, …)`, `fetchState(sql: postgres.TransactionSql, …)` and `storeState(sql: postgres.TransactionSql, …)`. Only the parameter type changes; the bodies don't.

- [ ] **Step 1: Write the migration** with a header comment saying why: the shared pooler rejects custom roles (link the spec), so `postgres` logs in and switches; `inherit false` keeps the grant to switching only. Then run `corepack pnpm supabase db reset`. Expected: it finishes without errors.

- [ ] **Step 2: Write the failing tests** in `server-role.test.ts`. Use two clients: `admin` on `inject('adminDatabaseUrl')` (logs in as `postgres`) and `server` on `inject('serverDatabaseUrl')`.
  - `runs the work as collab_server when logged in as postgres`: `asCollabServer(admin, tx => tx\`select current_user as u\`)`returns`u === 'collab_server'`.
  - `denies tables inside the call`: selecting from `public.documents` inside the helper rejects with `code: '42501'`.
  - `allows the three functions`: `select public.fetch_document_content(<random uuid>, 'content')` inside the helper resolves (to null).
  - `leaves the connection as the login role afterwards`: use a `max: 1` admin client. After a call, `select current_user` outside the helper returns `postgres`. The same holds after a callback that throws: the helper rejects with that error, and the next query outside is `postgres` again.
  - `is a no-op for collab_server itself`: through `server`, `current_user` is `collab_server`.
  - `never runs the work when the switch is refused`: as `admin`, create the role `role_probe_<Date.now()>` with `login password '<random hex>'` and no grant, and connect as it. The helper rejects with `code: '42501'`, and a `run` spy is never called. Drop the role in `finally`.

- [ ] **Step 3: Run** `corepack pnpm --filter @coauthor/server test server-role`. Expected: FAIL, because the module isn't found.

- [ ] **Step 4: Implement `server-role.ts`** to the interface above. A short header comment points to the spec and states the stopgap's limit.

- [ ] **Step 5: Run Step 3 again.** Expected: PASS, 6 tests.

- [ ] **Step 6: Route the call sites through the helper.** Change the three parameter types. In `server.ts`, wrap each call in `asCollabServer(sql, (tx) => …)`. In `access.test.ts`, put each `checkAccess(sql, …)` call through the helper; a local `check(...)` wrapper is fine.

- [ ] **Step 7: Run** `corepack pnpm --filter @coauthor/server test`, then `corepack pnpm typecheck`. Expected: all pass, including `server.test.ts`'s store and flush tests and `presence.test.ts`.

- [ ] **Step 8: Commit.** Message: `fix(server): queries run as collab_server whichever role logs in; postgres may switch to it`.

### Task 2: The startup role check, and docs

**Files:**

- Modify: `apps/server/src/server-role.ts` (add the check)
- Modify: `apps/server/src/server-role.test.ts`
- Modify: `apps/server/src/server.ts` (`CollabServer.checkRole`)
- Modify: `apps/server/src/main.ts`, `apps/server/src/main.test.ts`
- Modify: `apps/server/.env.example` (hosted `DATABASE_URL` comment)
- Modify: `docs/superpowers/specs/2026-12-07-server-core-design.md` (one line under the `collab_server` section, pointing to the new spec)
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (§6 "The server's own database login" item)

**Interfaces:**

- Consumes: `asCollabServer` and `SERVER_ROLE` (Task 1).
- Produces: `export class ServerRoleError extends Error`, with `name = 'ServerRoleError'`. Messages:
  - `Role check failed: queries run as ${actual}, not collab_server`
  - `Role check failed: ${postgres message}`
- Produces: `export async function checkServerRole(sql: postgres.Sql): Promise<void>`.
- Produces: `CollabServer.checkRole(): Promise<void>`, which runs `checkServerRole` on the server's pool.

- [ ] **Step 1: Write the failing tests.**
  - `server-role.test.ts`:
    - `checkServerRole passes for postgres and for collab_server` (both clients).
    - `checkServerRole fails with ServerRoleError for a role without the grant`: use the probe role from Task 1. The message starts with `Role check failed:`, contains `permission denied`, and doesn't contain the role's password.
  - `main.test.ts`:
    - `the start script fails before listening when queries can't run as collab_server`: start with `DATABASE_URL` as the probe role and a real `SUPABASE_URL`. `startServer` rejects with `ServerRoleError`, and the port doesn't open (use the existing `freePort` and `checkBackends` pattern).

- [ ] **Step 2: Run** `corepack pnpm --filter @coauthor/server test server-role main`. Expected: FAIL, because `checkServerRole` and `ServerRoleError` don't exist.

- [ ] **Step 3: Implement.**
  - `checkServerRole` lives in `server-role.ts`, and `checkRole` in `server.ts`.
  - In `startServer`, call `await server.checkRole()` after `checkDatabase()` and before `checkSigningKeys`, inside the same try, so a failure destroys the server.
  - In `main`, log `collab server: queries run as collab_server` after the LISTEN line.

- [ ] **Step 4: Run Step 2 again**, then the whole server suite. Expected: PASS.

- [ ] **Step 5: Smoke-test the built server.**
  - Run `corepack pnpm --filter @coauthor/server build`.
  - Run it against local Supabase with `DATABASE_URL` set to the admin URL (postgres). Expected: the log shows the LISTEN line, `queries run as collab_server`, the signing keys line, then listening. Stop it.

- [ ] **Step 6: Update the docs.**
  - `.env.example`: the hosted comment says the server may log in as `postgres.<project-ref>` and switches to `collab_server` itself (link the spec).
  - Server-core design: add the pointer line.
  - Slice plan §6: the item now reads that queries run as `collab_server` and the login stays `postgres` until the pooler or Pro, and mentions the migration push.

- [ ] **Step 7: Run the definition of done** from Global Constraints. Expected: all pass.

- [ ] **Step 8: Commit.** Message: `fix(server): refuse to start unless queries run as collab_server; docs`.
