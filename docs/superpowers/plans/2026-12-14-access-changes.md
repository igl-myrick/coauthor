# Access Changes While Connected Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The collaboration server follows access changes on open connections (close, read-only, reconnect), and the web app shows what it decided.

**Architecture:** A pure `decide` maps a fresh `checkAccess` answer to an action; `recheckDocument` applies it to every open connection of a document; a per-document queue merges, retries and gives up with `unavailable`; a listener turns `access_changed` notifications (and `LISTEN` recovery) into queue requests. The web content connection handles the provider's `onClose` reasons and a new `access_changed` stateless message.

**Tech Stack:** TypeScript, Hocuspocus 4.9 (server + provider), postgres.js, Vitest, Playwright, local Supabase.

**Spec:** `docs/superpowers/specs/2026-12-14-access-changes-design.md` (and spec §7.2 of `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`).

## Global Constraints

- No new dependencies, no migration, no Tiptap schema change, no Electron change (`CLAUDE.md`).
- No TypeScript computes a role: every re-check calls `checkAccess` (`apps/server/src/access.ts`), which calls `collab_access` / `effective_role`.
- Worktree `../coauthor-access-changes`, branch `feat/access-changes`; never commit to `main`.
- Done means `pnpm typecheck && pnpm lint && pnpm test` pass (local Supabase running), plus `pnpm test:e2e` for Task 5.
- Close reasons and the message shape come only from `packages/shared/src/collab.ts`.
- A failed re-check is retried after 1000, 2000 and 4000 ms (`DEFAULT_RECHECK_RETRY_DELAYS`), then the still-unchecked connections close with `unavailable`.

## Review Focus

1. **A downgraded editor's next update is dropped**, not stored: after the read-only message, text typed on that client never reaches `fetch_document_content`. (Task 1 test.)
2. **The owner's own connection on a trashed document survives as read-only**, while other connections on the same document close with `trashed`; restore then reconnects the owner. (Task 1 test.)
3. **An outdated client is never told to reconnect** by an unrelated grant change: its `readOnly` doesn't move, so `decide` returns `none`. (Task 1 unit test.)
4. **A socket drop is not a refusal** in the web app: `onClose` during a socket close leaves the state to `onStatus` (`offline`). (Task 4 test.)
5. **A Hocuspocus-originated close** ("Reset Connection", "Server closed the connection") leaves the document retrying as `unavailable`, never stuck on `connected`. (Task 4 test.)

---

### Task 1: Re-check one document's open connections

**Files:**

- Modify: `packages/shared/src/collab.ts` (after `OutdatedSchemaMessage`)
- Create: `apps/server/src/recheck.ts`
- Create: `apps/server/src/recheck.test.ts` (pure `decide` tests, no database)
- Modify: `apps/server/src/server.ts` (`ConnectionContext` gains `schemaVersion`; `CollabServer` gains `recheckDocument`)
- Modify: `apps/server/src/test/local.ts` (helpers)
- Modify: `apps/server/src/server.test.ts` (new `describe('access changes while connected')`)

**Interfaces:**

- Produces (shared):
  - `export const CLOSE_REASONS = ['invalid_name', 'not_found', 'forbidden', 'trashed', 'unavailable', 'reconnect'] as const;` `export type CloseReason = (typeof CLOSE_REASONS)[number];`
  - `export type AccessChangedMessage = { type: 'access_changed'; readOnly: true };`
- Produces (server, `recheck.ts`):
  - `export type RecheckAction = { kind: 'none' } | { kind: 'read_only' } | { kind: 'close'; reason: CloseReason };`
  - `export function decide(currentReadOnly: boolean, access: Access): RecheckAction`
  - `export async function recheckDocument(hocuspocus: Hocuspocus<ConnectionContext>, sql: postgres.Sql, documentId: string, opts: { closeOnFailure: boolean }): Promise<boolean>` — `true` when every connection was checked.
- Produces (`server.ts`): `ConnectionContext.schemaVersion: string | null`; `CollabServer.recheckDocument(documentId: string): Promise<boolean>` (calls the above with `closeOnFailure: false`; the queue in Task 2 replaces direct use).
- Produces (`test/local.ts`): `setGrantRole(docId, userId, role: GrantRole): Promise<void>` (admin `update … set role`), `revokeGrant(docId, userId): Promise<void>` (sets `revoked_at = now()`), `restoreDocument(docId): Promise<void>` (sets `deleted_at = null`).

- [ ] **Step 1: Write the failing `decide` tests** in `recheck.test.ts`:
  - refused `forbidden` → `{ kind: 'close', reason: 'forbidden' }` (same for `trashed`, `not_found`);
  - `currentReadOnly: false`, access `readOnly: true` → `{ kind: 'read_only' }`;
  - `currentReadOnly: true`, access `readOnly: false` → `{ kind: 'close', reason: 'reconnect' }`;
  - equal → `{ kind: 'none' }`; outdated (`readOnly: true, outdatedSchema: true`) with `currentReadOnly: true` → `none`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server test recheck` — expect FAIL (module missing).
- [ ] **Step 3: Add the shared types and `decide`.**
- [ ] **Step 4: Run** the same command — expect PASS.
- [ ] **Step 5: Write the failing server tests** in `server.test.ts`, each opening clients with the existing `connect`/`synced`, changing access with the new helpers, then calling `server!.recheckDocument(docId)`. Track closes by adding `closes: string[]` to `Client` and `onClose: ({ event }) => client.closes.push(event.reason)` in `connect`:
  - `revoked editor is closed with forbidden` — `closes` contains `'forbidden'`.
  - `demoted editor becomes read-only and is told` — `stateless` contains `JSON.stringify({ type: 'access_changed', readOnly: true })`; then `editor` client inserts `'late'` into `getText('t')`, `await sleep(200)`, `storedText(docId)` does not contain `'late'`.
  - `promoted viewer is told to reconnect` — `closes` contains `'reconnect'`.
  - `trash closes non-owners with trashed and keeps the owner read-only` — editor `closes` has `'trashed'`; owner gets the `access_changed` message and no close.
  - `restore reconnects the owner` — after trash + recheck, `restoreDocument` + recheck → owner `closes` has `'reconnect'`.
  - `purge closes everyone with not_found` — via existing `purgeDocument`.
  - `comments connections follow their own modes` — commenter on `doc:{id}:comments` demoted to viewer gets the message; commenter on content is unchanged.
  - `unchanged access does nothing` — `closes` and `stateless` empty after a recheck.
- [ ] **Step 6: Run** `pnpm --filter @coauthor/server test server` — expect the new tests FAIL.
- [ ] **Step 7: Implement `recheckDocument`.** For each of `documentName(id, 'content')` and `documentName(id, 'comments')`, take `hocuspocus.documents.get(name)?.getConnections()`, run `asCollabServer(sql, (tx) => checkAccess(tx, ctx.userId, name, ctx.schemaVersion))` per connection, then apply: `read_only` → `connection.readOnly = true` and `sendStateless(JSON.stringify(message))`; `close` → `connection.close({ code: 1000, reason })`. A thrown check is logged (`console.error('collab: re-check failed', { documentName, error })`), counts as unchecked, and when `closeOnFailure` closes that connection with `'unavailable'`. Store `schemaVersion: requestParameters.get('schemaVersion')` in the context in `onAuthenticate`.
- [ ] **Step 8: Run** `pnpm --filter @coauthor/server test` — expect PASS.
- [ ] **Step 9: Commit** — `feat(server): re-check open connections on a document`.

### Task 2: Merge, retry and admit safely

**Files:**

- Create: `apps/server/src/recheck-queue.ts`, `apps/server/src/recheck-queue.test.ts` (fake timers, fake `run`)
- Modify: `apps/server/src/config.ts` (`recheckRetryDelays?: readonly number[]`, `DEFAULT_RECHECK_RETRY_DELAYS = [1000, 2000, 4000]`)
- Modify: `apps/server/src/server.ts` (owns a queue; `onAuthenticate` and `connected` use it; `CollabServer.recheckDocument` is replaced by `notifyAccessChanged(documentId): void` and `recheckAll(): void`, and `destroy()` stops the queue first)
- Modify: `apps/server/src/server.test.ts`

**Interfaces:**

- Consumes: `recheckDocument` from Task 1.
- Produces:
  - `export function createRecheckQueue(opts: { run: (documentId: string, final: boolean) => Promise<boolean>; retryDelays: readonly number[] }): RecheckQueue`
  - `type RecheckQueue = { notify(documentId: string): void; recheck(documentId: string): void; count(documentId: string): number; idle(): Promise<void>; stop(): void }`. `notify` increments `count` and schedules; `recheck` only schedules. `idle()` resolves when nothing is running, queued or waiting to retry (for tests).
  - `ConnectionContext.seen: number` — the queue's `count` when the admitting check started.
  - `CollabServer.notifyAccessChanged(documentId: string): void`, `CollabServer.recheckAll(): void`, `CollabServer.settled(): Promise<void>` (= `queue.idle()`, for tests).

- [ ] **Step 1: Write the failing queue tests:**
  - `runs at most one at a time and once more after a burst` — three `notify('d')` while `run` is pending → `run` called exactly 2 times.
  - `retries a failed run on the delays, then runs final` — `run` resolves `false` → called again after 1000, 2000, 4000 ms; the 4th call has `final: true`; no 5th call.
  - `a success resets the retries` — `false` then `true` → 2 calls.
  - `count counts notify only` — `notify` ×2, `recheck` ×1 → `count('d') === 2`.
  - `stop cancels pending retries` — after `stop()`, advancing timers calls nothing.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server test recheck-queue` — expect FAIL.
- [ ] **Step 3: Implement `createRecheckQueue`** (a `Map<string, { running, again, attempt, timer }>`; documents are independent).
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Write the failing server tests** (switch Task 1's tests from `recheckDocument` to `notifyAccessChanged` + `await server!.settled()`):
      These two need a race and a fault the database can't produce on demand (changing grants or function privileges would leak into other test files sharing the local database), so `ServerConfig` gains `testHooks?: { afterAdmissionCheck?: (documentId: string) => Promise<void>; failRecheck?: () => boolean }`, documented as tests-only and never set by `main.ts`.
  - `a re-check that keeps failing closes with unavailable` — `recheckRetryDelays: [10, 10, 10]`, `failRecheck: () => true` (makes `recheckDocument`'s per-connection check throw); `notifyAccessChanged(docId)` → `closes` has `'unavailable'`; with `failRecheck` returning `true` only on the first call, nothing closes.
  - `a connection admitted while access changes is refused` — `afterAdmissionCheck` (runs once, after the first check) revokes the stranger-turned-viewer's grant and calls `notifyAccessChanged(docId)`; the connection ends with `refusal === 'forbidden'` (the re-run check in `onAuthenticate`), never `scope` set.
  - The `connected` fallback is the queue's `count` comparison; Task 2's queue tests cover `count`, and the code review checks the two lines.
- [ ] **Step 6: Run** — expect FAIL.
- [ ] **Step 7: Wire the queue.** `run = (id, final) => recheckDocument(hocuspocus, sql, id, { closeOnFailure: final })`. In `onAuthenticate`: parse the name first (`parseDocumentName`), `let seen = queue.count(id)`, run the check, and while `queue.count(id) !== seen` (at most 3 times) set `seen` again and re-run; put `seen` in the context. In `connected`: `if (queue.count(context.documentId) !== context.seen) queue.recheck(context.documentId)`. `recheckAll` calls `recheck` for every document ID parsed from `hocuspocus.documents.keys()` (deduplicated).
- [ ] **Step 8: Run** `pnpm --filter @coauthor/server test` — expect PASS.
- [ ] **Step 9: Commit** — `feat(server): merge, retry and admit access re-checks safely`.

### Task 3: Listen for `access_changed`

**Files:**

- Create: `apps/server/src/access-listener.ts`
- Modify: `apps/server/src/server.ts` (`listen()` starts it after the WebSocket listens; `destroy()` stops it first)
- Modify: `apps/server/src/server.test.ts`

**Interfaces:**

- Consumes: `notifyAccessChanged`, `recheckAll` (Task 2).
- Produces: `export async function startAccessListener(opts: { databaseUrl: string; onChange: (documentId: string) => void; onRecover: () => void }): Promise<{ stop(): Promise<void> }>`. Own postgres.js client `{ max: 1, onnotice: () => {} }`; `sql.listen('access_changed', onChange, onlisten)` where the first `onlisten` is the initial subscribe and every later one calls `onRecover`. `stop` ends the client with `{ timeout: 1 }`. A payload that isn't a UUID is ignored.

- [ ] **Step 1: Write the failing tests** (no direct `notifyAccessChanged` calls; changes go through `adminSql` only):
  - `a grant change reaches open connections through Postgres` — revoke → `closes` has `'forbidden'` within `vi.waitFor` default timeout.
  - `trash through Postgres closes non-owners` — `trashDocument` → editor `closes` has `'trashed'`.
  - `after the listener's connection drops, every open connection is re-checked` — `adminSql\`select pg_terminate_backend(pid) from pg_stat_activity where query ilike 'listen%access_changed%'\``, then `revokeGrant`immediately (its notification is lost), then expect`closes`has`'forbidden'` once postgres.js reconnects (`vi.waitFor`with`timeout: 15_000`).
  - `destroy stops listening` — after `server.destroy()`, `pg_stat_activity` has no `listen%access_changed%` backend.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server test server` — expect FAIL.
- [ ] **Step 3: Implement `startAccessListener` and wire it.**
- [ ] **Step 4: Run** `pnpm --filter @coauthor/server test` — expect PASS. Also `pnpm --filter @coauthor/server dev` starts cleanly against local Supabase (manual smoke, stop it after).
- [ ] **Step 5: Commit** — `feat(server): listen for access_changed and re-check after recovery`.

### Task 4: The web app reacts

**Files:**

- Create: `apps/web/src/content/access-changed.ts`, `apps/web/src/content/access-changed.test.ts`
- Modify: `apps/web/src/content/content-connection.ts`
- Modify: `apps/web/src/content/content-connection.live.test.ts`

**Interfaces:**

- Consumes: `CloseReason`, `AccessChangedMessage`, `isFinalRefusal` from `@coauthor/shared`; the server from Tasks 1–3 via `@coauthor/server`; `setGrantRole`, `revokeGrant` from `@coauthor/server/testing` (Task 1 adds them to `test/local.ts`, which that export points at).
- Produces: `export function parseAccessChangedMessage(payload: string): boolean` — `true` only for a JSON object with exactly `type: 'access_changed'` and `readOnly: true`; never throws.

- [ ] **Step 1: Write the failing parser tests** — accepts `'{"type":"access_changed","readOnly":true}'`; rejects `readOnly: false`, a missing `readOnly`, `'{"type":"outdated_schema","serverVersion":2}'`, `'null'`, `'[]'`, `'not json'`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test access-changed` — expect FAIL; **Step 3: implement**; **Step 4: run** — expect PASS.
- [ ] **Step 5: Write the failing live tests** in `content-connection.live.test.ts`, reusing its `startServer`/`socketTo`/`connect` and a state recorder:
  - `demote, raise, then revoke while open` — owner shares with `other` as editor; `other` connects (`connected`, `readOnly: false`); `setGrantRole(…, 'viewer')` → state `connected` with `readOnly: true` and the same provider (no `connecting` in between); `setGrantRole(…, 'editor')` → passes through `connecting` to `connected` `readOnly: false`, then an insert into the doc reaches `fetch_document_content`; `revokeGrant` → `{ kind: 'refused', reason: 'forbidden' }`.
  - `trash while open is refused as trashed` — editor ends `{ kind: 'refused', reason: 'trashed' }`.
  - `an unknown server close retries as unavailable` — get the server-side connection (`server.hocuspocus.documents.get(name)!.getConnections()[0]!.close({ code: 1000, reason: 'Server closed the connection' })`) → state `unavailable`, then `connected` again after `retryDelays: [50]`. (Add `startServer` returning the `CollabServer` as well as the port.)
  - `a socket drop is offline, not refused` — `server.hocuspocus.closeConnections()` is per-document; instead destroy and restart the server on the same port → state goes `offline` and back to `connected`, never `refused` or `unavailable`.
- [ ] **Step 6: Run** `pnpm --filter @coauthor/web test content-connection` — expect FAIL.
- [ ] **Step 7: Implement in `createContentConnection`:**
  - `onClose: ({ event }) => …` on the provider: return if `socket.status === WebSocketStatus.Disconnected` (the socket's own close sets that before providers hear it; the "socket drop" test pins the order) or if `provider !== created`. Otherwise: `reason === 'reconnect'` → `dropProvider(); connect();`; `isFinalRefusal(reason)` → `onRefused(reason)`; anything else → `onRefused('unavailable')`.
  - `onStateless`: `if (parseAccessChangedMessage(payload)) setConnected({ readOnly: true })`, before the outdated check.
- [ ] **Step 8: Run** `pnpm --filter @coauthor/web test` — expect PASS.
- [ ] **Step 9: Commit** — `feat(web): react to access changes while connected`.

### Task 5: Two people, end to end

**Files:**

- Create: `apps/web/e2e/access-changes.e2e.ts`

**Interfaces:**

- Consumes: `signIn`, `createDocument`, `editorOf` (`apps/web/e2e/app.ts`), `readUsers` (`users.ts`), the share steps from `skeleton.e2e.ts` (copy the few lines; don't refactor that file), and `ADMIN_DATABASE_URL` from `@coauthor/server`'s test stack (as `global-setup.ts` imports it) for a `postgres` client to change Ben's role. The share dialog can't change roles until task 4.4.

- [ ] **Step 1: Write the test** `Ben's access changes while he has the document open`: Ana creates and shares a document with Ben as editor; Ben opens it and types; Ana's side waits for `Saved`. Then with SQL: set Ben's grant to `viewer` → within 5 s Ben's editor has `contenteditable="false"` and the banner "You can view this document" is visible (5 s is well under the 30 s pull, so the server message caused it). Then set `revoked_at = now()` → within 5 s "You don't have access to this document" is visible.
- [ ] **Step 2: Run** `pnpm test:e2e -- access-changes` — expect PASS (the server and web changes are already in). If it fails, fix the cause in Tasks 1–4's code, not the test's timeouts.
- [ ] **Step 3: Run the full gate** — `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` — all PASS.
- [ ] **Step 4: Commit** — `test(e2e): access changes reach an open document`.
