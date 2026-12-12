# Hocuspocus server core (task 1.6): design

Status: draft for maintainer approval · 2026-12-07

This is task 1.6 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It creates `apps/server`: a Hocuspocus server that admits connections to documents and stores their content in Postgres. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`, mainly §7.1–7.2. ADR 0004 (`docs/adr/0004-schema-additions-lock-out-outdated-clients.md`) adds the schema version check.

**(call)** marks a decision the author made, not the maintainer.

## Intent

Real-time collaboration needs a server that only lets the right people into a document, in the right mode, and keeps its content. The editor (2.3) connects to it, and the skeleton test (2.5) runs it locally. RLS does not protect this path, since the server connects to Postgres with privileged credentials, so every permission check here is mandatory (`CLAUDE.md`).

## Goals

- **`onAuthenticate`**, spec §7.2 steps 1–6, plus the schema version check (ADR 0004).
- **Persistence** through `@hocuspocus/extension-database`: `fetch` and `store` against `document_content`, a store that writes only while the document is live, and `touch_content_edited` after a content store.
- **Tests** against an in-process Hocuspocus server and local Supabase, with real tokens.

## Non-goals

- **Access changes while connected** (`LISTEN access_changed`, re-checks, downgrades, reconnects): task 4.3.
- **The account deletion endpoint** (`POST /account/delete`): task 7.1.
- **Running the server outside tests** (a start script, a build, hosting): see "Running the server" below.
- **Any client code.** The editor (2.3) sends the schema version and handles the reasons defined here.

## Anti-goals

- **Role logic in TypeScript.** The role comes from `effective_role` only. The server maps the returned role to read-only per spec §7.2 step 6, and decides nothing else about roles.
- **A late save that undoes a purge or a trash.** `store` must not write to a document that is no longer live.
- **Defining schema nodes or marks here.** The server imports `CONTENT_SCHEMA_VERSION` from `@coauthor/editor` and nothing schema-shaped of its own.

## Dependencies (maintainer approved, 2026-12-07)

`apps/server` dependencies, pinned exactly, at the newest versions past the repo's 7-day release-age rule:

- `@hocuspocus/server` 4.9.0 and `@hocuspocus/extension-database` 4.9.0;
- `jose` 6.2.19, already in the lockfile;
- `postgres` 3.4.9, the version `packages/db-tests` uses;
- `yjs` 13.6.33, the version `packages/editor` uses;
- `@coauthor/editor` (workspace).

Dev dependency: `@hocuspocus/provider` 4.9.0, so tests connect a real client. The plan listed it under 2.3, and the maintainer approved it now.

## Approaches

|                | Approach                                                                                                                                                                                  | Trade-off                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (chosen)** | A factory, `createCollabServer(config)`, that builds a configured `Hocuspocus` instance. Its hooks are small functions in separate files: token check, document name, admission, storage. | Each check is testable on its own, and tests start an in-process server on a free port. The account endpoint (7.1) and `LISTEN` (4.3) add hooks without reshaping it. |
| B              | One `server.ts` with every hook inline.                                                                                                                                                   | Fewer files, but admission rules would only be testable through a WebSocket, and 4.3 re-runs the same checks for open connections, so they must be callable.          |

4.3 must re-run the `onAuthenticate` checks for every open connection (spec §7.2), so the checks belong in a function both can call. That rules out B.

## Design

### Configuration

```ts
type ServerConfig = {
  databaseUrl: string; // privileged Postgres connection (the server bypasses RLS)
  supabaseUrl: string; // JWKS at `${supabaseUrl}/auth/v1/.well-known/jwks.json`, issuer `${supabaseUrl}/auth/v1`
  port: number; // 0 in tests picks a free port
};
```

`configFromEnv(env)` reads `DATABASE_URL`, `SUPABASE_URL` and `PORT` (default 1234), and throws naming every missing variable. **(call)**

### Document names (spec §7.1)

`parseDocumentName(name)` returns `{ documentId, kind: 'content' | 'comments' }` for `doc:{uuid}` and `doc:{uuid}:comments`, and `null` for anything else. The UUID must be a canonical lowercase UUID. **(call: Postgres prints UUIDs in lowercase, and the client builds names from IDs it got from Postgres or generated with `uuidv7()`, so accepting other forms would only allow two names for one document.)**

### Verifying the token (spec §7.2 step 1)

`jose`'s `createRemoteJWKSet` on the JWKS URL, and `jwtVerify` with `issuer` and `audience: 'authenticated'`. The user ID is the `sub` claim. **(call: `aud` is `authenticated` for signed-in users in Supabase, so this refuses `anon` and service-role keys.)** The key set is created once per server, and `jose` caches and refreshes the keys. Tests may pass a key set instead (`ServerConfig` gets an optional `keys` for this). Real-token tests use the local Supabase JWKS.

### Admission: `checkAccess`

```ts
type Access =
  | { ok: true; userId: Uuid; documentId: Uuid; kind: 'content' | 'comments'; readOnly: boolean; reason?: 'outdated_schema' }
  | { ok: false; reason: Refusal };
type Refusal = 'unauthorized' | 'invalid_name' | 'not_found' | 'forbidden' | 'trashed';

checkAccess(sql, userId, documentName, clientSchemaVersion): Promise<Access>
```

In order, as spec §7.2 lists them:

1. **Name** (step 2): `parseDocumentName`, else `invalid_name`. No query runs for a bad name.
2. **Facts:** one call, `select * from public.collab_access($user, $id)` (see "Database connection and role").
3. **Profile** (spec §4.2: "A tombstoned or missing profile is refused everywhere", including `onAuthenticate`): `profile_live` false gives `forbidden`. This covers access tokens issued before an account deletion.
4. **Document** (step 3): not `document_exists`, or `purged_at` set, gives `not_found`.
5. **Role** (step 4): `role` null gives `forbidden`.
6. **Trash** (step 5): a trashed document admits only the owner, read-only for both kinds. Anyone else gets `trashed`.
7. **Mode** (step 6): content is read-only for `viewer` and `commenter`; comments are read-only for `viewer`.
8. **Schema version** (ADR 0004): a **content** connection whose client version is lower than `CONTENT_SCHEMA_VERSION`, or missing or not a positive integer, is read-only with `reason: 'outdated_schema'`. A higher version is admitted normally. **(call: comments docs don't hold ProseMirror content, so the check applies to content only. A missing version means a client from before ADR 0004 was built, and that client must not write.)**

The order of steps 4–6 matters for what a refused user learns. A user with no role on a document is refused as `forbidden` whether or not it is trashed, so they never learn that it is trashed. A purged document is `not_found` for everyone. **(call, following spec §6.3's reason order. The trashed reason exists so a former collaborator can show "Moved to trash by {name}", and since trash keeps grants, their role still resolves.)**

The token check runs first in the hook. A missing or invalid token is `unauthorized`, before any database query.

### The `onAuthenticate` hook

It verifies the token and calls `checkAccess` with `requestParameters.get('schemaVersion')`.

- **Refusal:** it throws an error whose `reason` is the refusal code. Hocuspocus sends it to the client as a permission-denied message (`writePermissionDenied(error.reason)`). **(call)**
- **Unavailable:** if the access check itself fails (the database can't be reached), the server logs the error and refuses with `unavailable`. That isn't a decision about the user, so a client may retry later. 2.3 must treat it differently from the access refusals. **(added after the final review)**
- **Admission:** it sets `connectionConfig.readOnly`, and returns `{ userId, documentId, kind, outdatedSchema }` as the connection's context.

**The outdated-schema reason.** Hocuspocus's own messages say only "read-only" or "read-write", the same as for a role. So after authentication (the `connected` hook), a connection whose context has `outdatedSchema: true` gets a stateless message, `{"type":"outdated_schema","serverVersion":N}`. 2.3 handles it per ADR 0004. **(call: stateless messages are Hocuspocus's channel for app-defined signals, and a role-based read-only connection never gets one, so the two can't be confused.)**

The client sends its version as the `schemaVersion` connection parameter (the provider's `parameters` option). **(call)**

### Persistence (spec §7.2, "Persistence")

`new Database({ fetch, store })`, with the server's `debounce: 2000` and `maxDebounce: 10000`.

The SQL already exists and `packages/db-tests` already tests it (migration `20261205000300_document_content.sql`). The server calls it and adds no SQL of its own for content:

- **`fetch`:** `select public.fetch_document_content($id, $kind)`. It returns the state for live and trashed documents and `null` for purged or missing ones.
- **`store`:** `select public.store_document_content($id, $kind, $state)`. It writes only while the document is live, with `for share` so a concurrent trash or purge waits or is seen rather than racing. After a content store that wrote, it calls `touch_content_edited` itself, in the same statement.
- `store` receives the document name, so it parses the name again rather than trusting the connection context: a debounced store can run after its connections have closed. **(call)**
- A store for a name that doesn't parse writes nothing. That can't happen, since `onAuthenticate` refuses such names.

### Database connection and role (maintainer, 2026-12-07: a dedicated limited role)

The server connects as its own login role, **`collab_server`**, which may run four functions and touch no table directly. **(name: call)**

**Migration** (`supabase/migrations/<timestamp>_collab_server_role.sql`; this design is the notice `CLAUDE.md` requires before writing one):

- `create role collab_server nologin noinherit;`. The migration doesn't make it log in or give it a password, since a password must never be in a migration.
- A new `security definer` function, `public.collab_access(p_user uuid, p_document_id uuid)`. It returns one row of facts: `profile_live` (profile exists and is not a tombstone), `document_exists`, `deleted_at`, `purged_at`, and `role` (`public.effective_role(p_user, 'document', p_document_id)`). It decides nothing. The admission rules stay in `checkAccess`, and the role still comes only from `effective_role`. **(call: one round trip, and the server needs no `select` on `profiles` or `documents`. Those tables have RLS with no policy for this role, so direct reads would return nothing anyway.)**
- `grant usage on schema public to collab_server;` and `grant execute` on exactly `collab_access`, `fetch_document_content` and `store_document_content`. Revoke `collab_access` from `public`, `anon` and `authenticated`. `store_document_content` calls `touch_content_edited` itself, as a definer function, so the role needs no grant on it.
- **Turning on login:**
  - **Locally,** the server's test global setup runs `alter role collab_server login password '<local-only value>'` as `postgres`. That value is in the test code, so it's local only.
  - **Hosted,** the maintainer runs that statement once in the Supabase SQL editor with a generated password. 3.2's checklist gains this step. **(call)**
- 4.3's `LISTEN` needs no grant. 7.1's account endpoint needs the preview function, and 7.1 adds that grant.

**Hosted, the server logs in as `postgres`** (2026-12-11). Supabase's shared pooler rejects custom roles on this project, so each query switches to `collab_server` in its own transaction instead. See `2026-12-11-collab-server-role-switch-design.md`.

One `postgres` pool per server (`max: 10`), closed when the server is destroyed. Queries use the library's tagged templates, with parameters only. **(call)**

### Running the server

1.6 delivers `createCollabServer` and `configFromEnv`. It has no start script. Node runs TypeScript natively, but the workspace packages it imports use extensionless relative imports, which Node's type stripping can't resolve. So running it outside Vitest needs a build or a TypeScript runner, which is a dependency choice. The first task that needs a running server (2.3 for local development, 2.5 for the end-to-end test, 3.1 for Render) makes that choice and asks for that dependency. **(call; see "Questions for the maintainer".)**

### Files

```
apps/server/
  package.json        # @coauthor/server; scripts typecheck, test
  tsconfig.json
  vitest.config.ts    # global setup checks local Supabase is up, as packages/db-tests does
  src/
    config.ts         # ServerConfig, configFromEnv
    document-name.ts  # parseDocumentName
    token.ts          # verifyToken (jose)
    access.ts         # checkAccess
    storage.ts        # fetchState, storeState
    server.ts         # createCollabServer: hooks, Database extension, stateless message
    index.ts          # exports
    *.test.ts
```

`apps/server` joins the root ESLint config and Turborepo's `typecheck` and `test` tasks, like the existing packages.

Outside `apps/server`:

- `supabase/migrations/<timestamp>_collab_server_role.sql`: the role, `collab_access`, and the grants.
- `packages/db-tests/src/collab-server.test.ts`: the migration tests.

There is no Dexie or `packages/shared` change.

## Tests

**Unit (no network):**

- `parseDocumentName`: both forms; uppercase, missing prefix, extra suffix, non-UUID → `null`.
- `configFromEnv`: defaults and the missing-variable error.

**Migration** (`packages/db-tests`, against local Supabase, as `CLAUDE.md` requires for migrations and RPC functions):

- `collab_access` returns the right facts for a live, trashed, purged and missing document, a tombstoned profile, and a user with no grant.
- `collab_server` can run its three functions, and can't select from `documents`, `profiles`, `access_grants` or `document_content`, or call `apply_mutations`.
- `anon` and `authenticated` can't call `collab_access`.

**Against local Supabase** (the server connects as `collab_server`; real JWKS):

- **`verifyToken`:**
  - A real token for a local test user is accepted.
  - These are refused: an expired token, a token signed by another key, the anon key, a token whose issuer is wrong.
  - Test users are created and signed in through local Supabase Auth with email and password. That is local only (slice plan 1.8).
  - Local Auth allows 30 sign-ups and sign-ins per 5 minutes per IP (`supabase/config.jsonc`). So tests create users through the Auth admin API with the local service-role key, which isn't rate-limited as a sign-up, and sign each user in once per test file. Tests stay under the limit without changing `config.jsonc`. **(call)**
- **Profiles:** a tombstoned profile with a still-valid token is refused with `forbidden`, and so is a user with no profile row.
- **`checkAccess`, one test per row of spec §2's capability table** that it touches:
  - owner, editor, commenter and viewer, on content and on comments;
  - a stranger, on a live document and on a trashed one (`forbidden` both times);
  - a trashed document: the owner is admitted read-only; an editor is refused with `trashed`;
  - a purged document (`not_found`), a missing one (`not_found`), an invalid name (`invalid_name`).
- **Schema version:** a lower, missing or garbage version gives content read-only with `outdated_schema`. Comments are unaffected. A higher version is read-write.
- **Through the in-process server, with `@hocuspocus/provider`:**
  - An editor's edit is stored and fetched back by a second client after a reconnect.
  - A viewer's edit is not stored.
  - A refused connection receives its reason.
  - An outdated client receives the `outdated_schema` stateless message and is read-only.
- **Storage through the server** (the SQL itself is already covered in `packages/db-tests/src/content.test.ts`):
  - An edit made after the document is trashed is not stored.
  - A content edit sets `content_edited_at`.
  - The owner of a trashed document reads its content.
  - Two `Y.Doc`s converge through the server after concurrent edits (CLAUDE.md's Yjs test layer).

Debounce is set to 0 in tests, through a `ServerConfig` option, so stores are immediate. **(call)**

## Maintainer decisions

- **2026-12-07:** the dependencies listed above, including `@hocuspocus/provider` as a dev dependency now.
- **2026-12-07:** the server connects as a dedicated limited role (`collab_server`), which needs a migration. The maintainer pushes it after the task (`CLAUDE.md`).

## Left to the builder

- Helper shapes, file-internal structure and test fixtures.
- How tests create and sign in local users, as long as it uses only local Supabase.
- Error messages.
