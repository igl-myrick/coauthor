# Hocuspocus Server Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `apps/server`: a Hocuspocus server that admits connections to `doc:{uuid}` and `doc:{uuid}:comments` per spec §7.2 and ADR 0004. It stores content through the existing SQL functions and connects to Postgres as a dedicated limited role, `collab_server`.

**Architecture:**

- A migration adds the `collab_server` role and one fact-returning function, `collab_access`.
- In `apps/server`:
  - `checkAccess` turns those facts plus the client's schema version into an admission decision.
  - `verifyToken` checks Supabase JWTs with `jose`.
  - `createCollabServer` wires both into `onAuthenticate`, the Database extension and a stateless `outdated_schema` message.
- Tests run an in-process server against local Supabase with real tokens.

**Tech Stack:** TypeScript, `@hocuspocus/server` 4.9.0, `@hocuspocus/extension-database` 4.9.0, `@hocuspocus/provider` 4.9.0 (dev), `jose` 6.2.19, `postgres` 3.4.9, `yjs` 13.6.33, Vitest, local Supabase.

**Spec:** `docs/superpowers/specs/2026-12-07-server-core-design.md` (approved 2026-12-07). It builds on spec §2, §4.2 and §7.1–7.2 of `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`, and on `docs/adr/0004-schema-additions-lock-out-outdated-clients.md`.

## Global Constraints

- **Branch:** `feat/server-core` (created from `main`, design committed). Never commit to `main` or touch `production`.
- **Never** run `supabase db push`, `supabase link`, or anything that writes to a remote project. After a migration change, run `pnpm supabase db reset` locally only.
- **Dependencies (approved):** exactly the following. Anything else: stop and ask.
  - `apps/server` dependencies, pinned exactly: `@hocuspocus/server` 4.9.0, `@hocuspocus/extension-database` 4.9.0, `jose` 6.2.19, `postgres` 3.4.9, `yjs` 13.6.33, `@coauthor/editor` `workspace:*`.
  - Dev dependencies: `@hocuspocus/provider` 4.9.0 and `@types/node` 24.19.4 (the version `packages/db-tests` uses).
- **Role name:** `collab_server`. **Function:** `public.collab_access(p_user uuid, p_document_id uuid)`. It returns `profile_live boolean, document_exists boolean, deleted_at timestamptz, purged_at timestamptz, role text`.
- **Role logic** comes only from `effective_role`, which `collab_access` calls. TypeScript maps the role to read-only per spec §7.2 step 6 and nothing else.
- **Refusal reasons** (sent with `writePermissionDenied`): `unauthorized`, `invalid_name`, `not_found`, `forbidden`, `trashed`.
- **Stateless message** to an outdated client: `{"type":"outdated_schema","serverVersion":<CONTENT_SCHEMA_VERSION>}`. Connection parameter: `schemaVersion`.
- **Persistence:**
  - `fetch` calls `public.fetch_document_content(id, kind)`, and `store` calls `public.store_document_content(id, kind, state)`. No other content SQL.
  - `debounce: 2000`, `maxDebounce: 10000`, overridable in `ServerConfig` for tests.
- **JWT:** issuer `${supabaseUrl}/auth/v1`, audience `authenticated`, JWKS `${supabaseUrl}/auth/v1/.well-known/jwks.json`, user ID from `sub`.
- **Local-only test password** for `collab_server`: set by test setup with `alter role … login password`. Never in a migration.
- **Code style:** named exports, no `any`, `GLOSSARY.md` terms.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` passes with local Supabase running and reset to the newest migration.

## Review Focus

1. **A schema version that isn't a plain positive integer** (`"1.5"`, `"0"`, `"-1"`, `" 1"`, `"abc"`). Expected: content is read-only with `outdated_schema`. Task 4, test `odd schema versions are outdated`.
2. **One user with both docs of a document open** (content and comments) as a commenter. Expected: content is read-only and comments are writable, each by its own connection. Task 5, test `a commenter's two connections get their own modes`.
3. **Destroying the server with a store still waiting on its debounce.** Expected: the store runs before the pool closes, and the content is saved. Task 5, test `destroy flushes pending stores`.
4. **Supabase Auth unreachable when a client connects.** Expected: the connection is refused with `unauthorized`, and the server keeps running. Task 3, test `an unreachable JWKS refuses, not crashes`.
5. **A document name that doesn't parse.** Expected: refused as `invalid_name` without any database query. Task 4, test `a bad name runs no query`.

---

### Task 1: The `collab_server` role and `collab_access`

**Files:**

- Create: `supabase/migrations/20261207000100_collab_server_role.sql`
- Test: `packages/db-tests/src/collab-server.test.ts`

**Interfaces:**

- Produces:
  - Role `collab_server` (`nologin noinherit`), with `usage` on schema `public` and `execute` on only `collab_access`, `fetch_document_content(uuid, text)` and `store_document_content(uuid, text, bytea)`.
  - `public.collab_access` is `security definer`, `set search_path = ''`, `stable`, and returns exactly one row. It is revoked from `public`, `anon` and `authenticated`.

- [ ] **Step 1: Write the failing tests** in `collab-server.test.ts`, using the existing `harness.ts` helpers (`createUser`, `seedDocument`, `seedGrant`, `sql`, `deleteAccountData` from `rpcs.ts`, `trash` from `mutations.ts`):
  - **`collab_access` facts:**
    - `facts for an owner of a live document`: `{ profile_live: true, document_exists: true, deleted_at: null, purged_at: null, role: 'owner' }`.
    - `facts for an editor, and for a user with no grant` (`role: null`).
    - `facts for a trashed and a purged document` (`deleted_at` set; `purged_at` set).
    - `facts for a missing document` (`document_exists: false`, `role: null`).
    - `facts for a tombstoned profile` (after `deleteAccountData`, `profile_live: false`) and `for a user with no profile row` (a random UUID).
  - **Privileges:** each of these runs inside `sql.begin` with `set local role collab_server`, then rolls back.
    - `collab_server can run its three functions`.
    - `collab_server cannot read tables`: `select` from `documents`, `profiles`, `access_grants` and `document_content` each throws `permission denied`.
    - `collab_server cannot call other functions`: `apply_mutations`, `touch_content_edited` and `effective_role`.
  - `anon and authenticated cannot call collab_access` (via the `asAnon` and `asUser` helpers).
- [ ] **Step 2: Run** `pnpm --filter @coauthor/db-tests test collab-server`. Expected: FAIL. Global setup reports the database as behind, or the function is missing.
- [ ] **Step 3: Write the migration.** Header comment: why the role exists (RLS does not protect the server path; least privilege), and that login is turned on outside migrations. Use `create role` guarded so `db reset` works: `do $$ begin if not exists (select from pg_roles where rolname = 'collab_server') then create role collab_server nologin noinherit; end if; end $$;`.
- [ ] **Step 4: Run** `pnpm supabase db reset`, then `pnpm --filter @coauthor/db-tests test`. Expected: PASS, the whole db-tests suite.
- [ ] **Step 5: Commit** `feat(db): collab_server role and collab_access`.

### Task 2: `apps/server` package, config and document names

**Files:**

- Create: `apps/server/package.json`, `apps/server/tsconfig.json`, `apps/server/vitest.config.ts`
- Create: `apps/server/src/config.ts`, `apps/server/src/document-name.ts`, `apps/server/src/index.ts`
- Test: `apps/server/src/config.test.ts`, `apps/server/src/document-name.test.ts`

**Interfaces:**

- Produces:
  - `package.json`: name `@coauthor/server`, `private`, `type: module`, `exports: { ".": "./src/index.ts" }`, scripts `typecheck: tsc --noEmit` and `test: vitest run`, with the dependencies from Global Constraints. Install with `pnpm install` (`pnpm-lock.yaml` changes). `tsconfig.json` follows `packages/db-tests/tsconfig.json`, with `types: ["node"]`.
  - `type ServerConfig = { databaseUrl: string; supabaseUrl: string; port: number; debounce?: number; maxDebounce?: number; keys?: JWTVerifyGetKey }`. `JWTVerifyGetKey` is from `jose`.
  - `configFromEnv(env: Record<string, string | undefined>): ServerConfig`. It reads `DATABASE_URL`, `SUPABASE_URL` and `PORT` (default `1234`), throws one error naming every missing variable, and rejects a `PORT` that isn't an integer from 0 to 65535.
  - `type DocumentKind = 'content' | 'comments'`
  - `parseDocumentName(name: string): { documentId: string; kind: DocumentKind } | null`. Pattern: `^doc:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(:comments)?$`.
  - `index.ts` exports these. Later tasks add to it.

- [ ] **Step 1: Write the failing tests:**
  - **`parseDocumentName`:**
    - `doc:<uuid>` gives `content`, and `doc:<uuid>:comments` gives `comments`.
    - `null` for: uppercase hex, no `doc:` prefix, `:comment`, a trailing space, `doc:<uuid>:comments:x`, and a 35-character id.
  - **`configFromEnv`:**
    - the default port is 1234;
    - `PORT: '0'` gives 0;
    - with nothing set, the error message names both `DATABASE_URL` and `SUPABASE_URL`;
    - `PORT: 'abc'` throws.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server test`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the package files and both modules.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/server test && pnpm --filter @coauthor/server typecheck && pnpm lint`. Expected: PASS. ESLint picks up `apps/server` through `projectService` with no config change; if it doesn't, stop and report.
- [ ] **Step 5: Commit** `feat(server): package, config and document names`.

### Task 3: Token verification and the local test kit

**Files:**

- Create: `apps/server/src/token.ts`, `apps/server/src/test/global-setup.ts`, `apps/server/src/test/local.ts`
- Modify: `apps/server/vitest.config.ts` (`globalSetup`, `fileParallelism: false`, 30 s timeouts as in `packages/db-tests`)
- Test: `apps/server/src/token.test.ts`

**Interfaces:**

- Produces, in `token.ts`:
  - `createKeys(supabaseUrl: string): JWTVerifyGetKey` (`createRemoteJWKSet`).
  - `verifyToken(token: string, keys: JWTVerifyGetKey, supabaseUrl: string): Promise<string | null>`. It returns the `sub` user ID, or `null` for any failure: a bad signature, an expired token, a wrong issuer or audience, a missing `sub`, or an unreachable JWKS. It never throws.
- Produces, in `test/global-setup.ts`:
  - It checks that local Supabase is up and that its migrations are current, the same check as `packages/db-tests/src/global-setup.ts`.
  - As `postgres`, it runs `alter role collab_server login password 'collab-server-local'`.
  - It reads `API_URL`, `ANON_KEY` and `SERVICE_ROLE_KEY` from `pnpm exec supabase status -o env`, unless `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are already set, and passes them to tests with Vitest's `provide`.
- Produces, in `test/local.ts`:
  - `adminSql`: a `postgres` connection as `postgres`, for seeding.
  - `serverDatabaseUrl`: `postgresql://collab_server:collab-server-local@127.0.0.1:54322/postgres`.
  - `supabaseUrl`, `anonKey`, `serviceRoleKey`.
  - `createSignedInUser(): Promise<{ id: string; token: string }>`:
    - creates the user with `POST /auth/v1/admin/users`, `email_confirm: true` and a random password, using the service-role key;
    - signs in once with `POST /auth/v1/token?grant_type=password`, using the anon key.
  - `seedDocument(ownerId)`, `seedGrant(docId, userId, role)`, `trashDocument(docId)` and `purgeDocument(docId)`: direct SQL as `postgres`. Purge uses `select public.purge_document(id)`.
  - `tombstone(userId)`: `select public.delete_account_data(id)`.

- [ ] **Step 1: Write the failing tests** in `token.test.ts`:
  - `accepts a real local token`: returns the user's id.
  - `refuses an expired token`: sign a token with a key from `jose`'s `generateKeyPair('ES256')`, with that key's public JWK as a local key set, and `exp` in the past.
  - `refuses a token signed by another key`: the same local token, verified against the real JWKS.
  - `refuses the anon key`: its `aud`/`role` isn't `authenticated`.
  - `refuses a wrong issuer`: a local key set with a correct audience and `iss: 'https://evil.example/auth/v1'`.
  - `an unreachable JWKS refuses, not crashes` (Review Focus 4): `createKeys('http://127.0.0.1:1')`, then `verifyToken` resolves `null`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server test token`. Expected: FAIL.
- [ ] **Step 3: Implement** `token.ts`, the global setup and the test kit.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/server test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): verify Supabase tokens`.

### Task 4: `checkAccess`

**Files:**

- Create: `apps/server/src/access.ts`
- Test: `apps/server/src/access.test.ts`

**Interfaces:**

- Consumes: `parseDocumentName` (Task 2); the test kit (Task 3); `CONTENT_SCHEMA_VERSION` from `@coauthor/editor`.
- Produces:
  - `type Refusal = 'unauthorized' | 'invalid_name' | 'not_found' | 'forbidden' | 'trashed'`
  - `type Access = { ok: true; documentId: string; kind: DocumentKind; readOnly: boolean; outdatedSchema: boolean } | { ok: false; reason: Refusal }`
  - `checkAccess(sql: postgres.Sql, userId: string, documentName: string, clientSchemaVersion: string | null): Promise<Access>`
  - It follows design steps 1–8 exactly. The schema version counts as valid only if it matches `^[1-9][0-9]*$`. Content is read-only and `outdatedSchema: true` when the version is invalid or lower than `CONTENT_SCHEMA_VERSION`. Comments ignore the version.

- [ ] **Step 1: Write the failing tests.** `sql` connects as `collab_server`, through `serverDatabaseUrl`.
  - **Roles:** a table-driven test for `owner`, `editor`, `commenter` and `viewer`, each on `content` and `comments`, giving the expected `readOnly`:
    - content: `false`, `false`, `true`, `true`;
    - comments: `false`, `false`, `false`, `true`.
  - **Refusals:**
    - `a stranger is forbidden, live or trashed`.
    - `a trashed document admits only the owner, read-only for both kinds`. An editor gets `trashed`.
    - `purged and missing documents are not_found`.
    - `a tombstoned profile is forbidden`, and so is `a user with no profile` (a random UUID as `userId`).
  - **Names:** `a bad name runs no query` (Review Focus 5): pass a `sql` whose every query throws (a `postgres` connection to port 1). The result is `{ ok: false, reason: 'invalid_name' }`.
  - **Schema version:**
    - `a lower schema version makes content read-only and outdated`: use `String(CONTENT_SCHEMA_VERSION - 1)` when it is at least 1; otherwise `'0'`, which is invalid.
    - `a missing version is outdated`.
    - `odd schema versions are outdated` (Review Focus 1): `"1.5"`, `"0"`, `"-1"`, `" 1"` and `"abc"` all give `outdatedSchema: true`.
    - `a higher version is read-write`.
    - `comments ignore the schema version`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server test access`. Expected: FAIL.
- [ ] **Step 3: Implement `access.ts`.** One query: `select * from public.collab_access(${userId}, ${documentId})`.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/server test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): admission checks`.

### Task 5: The server

**Files:**

- Create: `apps/server/src/storage.ts`, `apps/server/src/server.ts`
- Modify: `apps/server/src/index.ts`
- Test: `apps/server/src/server.test.ts`

**Interfaces:**

- Consumes: `ServerConfig`, `parseDocumentName`, `verifyToken`, `createKeys`, `checkAccess`, and the test kit.
- Produces:
  - In `storage.ts`:
    - `fetchState(sql, documentName): Promise<Uint8Array | null>`
    - `storeState(sql, documentName, state: Uint8Array): Promise<void>`

    Both parse the name and do nothing (`fetch` returns `null`) for a name that doesn't parse.

  - In `server.ts`:
    - `type CollabServer = { hocuspocus: Hocuspocus; listen(): Promise<{ port: number }>; destroy(): Promise<void> }`
    - `createCollabServer(config: ServerConfig): CollabServer`
  - **`onAuthenticate`:**
    1. `verifyToken`; a null result throws with `reason: 'unauthorized'`.
    2. `checkAccess` with `requestParameters.get('schemaVersion')`. A refusal throws an error with `reason` set.
    3. On admission, it sets `connectionConfig.readOnly` and returns `{ userId, documentId, kind, outdatedSchema }`.
  - **`connected`:** when `context.outdatedSchema`, it sends the stateless JSON message from Global Constraints.
  - **Database extension:** `{ fetch: ({ documentName }) => fetchState(...), store: ({ documentName, state }) => storeState(...) }`.
  - **`destroy()`:** flushes pending debounced stores (Hocuspocus's flush-all method, per its `index.d.ts`), closes the Hocuspocus server, then ends the pool.
  - `index.ts` exports `createCollabServer`, `configFromEnv` and the `ServerConfig`, `CollabServer` and `Refusal` types.

- [ ] **Step 1: Write the failing tests** in `server.test.ts`. Use `HocuspocusProvider` with `websocketProvider` on `ws://127.0.0.1:<port>`, the token as a function, and `parameters: { schemaVersion: String(CONTENT_SCHEMA_VERSION) }`. Use `debounce: 0` and `maxDebounce: 0` unless a test says otherwise, `vi.waitFor` for async outcomes, and destroy every provider and server in `afterEach`.
  - **Storage and access:**
    - `an editor's edit is stored and read back by a new client`: write to a `Y.Text` or `Y.XmlFragment`. After the first client disconnects, a second client sees it, and `fetch_document_content` returns a non-null state.
    - `a viewer's edit is not stored`: the stored state doesn't contain it, and a second client doesn't see it.
    - `a refused connection receives its reason`: a stranger, through the provider's `onAuthenticationFailed`, gets `forbidden`; a bad token gets `unauthorized`.
    - `an edit after trash is not stored`: the owner connects, the document is trashed through `adminSql`, the owner edits, and the stored state is unchanged.
    - `a content edit sets content_edited_at`.
    - `the owner reads a trashed document's content`: the provider's authenticated scope is `readonly`, and the content arrives.
  - **Schema version:** `an outdated client gets outdated_schema and is read-only`:
    - `parameters: { schemaVersion: '0' }`;
    - `onStateless` receives `{"type":"outdated_schema","serverVersion":CONTENT_SCHEMA_VERSION}`;
    - the authenticated scope is `readonly`.
  - **Two connections:** `a commenter's two connections get their own modes` (Review Focus 2): content is read-only and comments are read-write, both open at once.
  - **Convergence:** `two clients converge through the server`: concurrent inserts at the same position in two clients; afterwards both `Y.Doc`s have equal `toJSON()`, and so does a third client after a reconnect.
  - **Destroy:** `destroy flushes pending stores` (Review Focus 3): `debounce: 60_000`, an edit, then `await server.destroy()`. `fetch_document_content` then returns the edit.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server test server`. Expected: FAIL.
- [ ] **Step 3: Implement** `storage.ts`, `server.ts` and the exports.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/server test` twice. Expected: PASS both times, with no stray output.
- [ ] **Step 5: Run the definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: all pass.
- [ ] **Step 6: Commit** `feat(server): the collaboration server`.
