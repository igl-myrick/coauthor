# Sync Worker (Online) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sync worker in `packages/sync` that pushes the outbox through `apply_mutations`, applies the results, pulls through `pull_changes`, handles resets, and runs in only one tab per database, using Web Locks.

**Architecture:**

- `transport.ts` defines the interface the app implements with supabase-js. `packages/sync` never imports Supabase.
- `protection.ts` computes which local rows pending outbox entries protect.
- `push.ts` picks batches and applies results.
- `pull.ts` applies pages and holds the cursor when a page skipped a protected row.
- `reset.ts` runs the full re-pull.
- `worker.ts` owns runs, triggers, pausing and the lock.
- Integration tests in `packages/db-tests` drive the real RPCs through a transport built on the existing `applyAs` and `pullAs` helpers.

**Tech Stack:** TypeScript, Dexie 4 (`dexie@4.4.7`, including `liveQuery`), `fake-indexeddb@6.2.8`, Vitest, the Web Locks API (built in), and local Supabase for `packages/db-tests`. No new library.

**Spec:** `docs/superpowers/specs/2026-12-07-sync-worker-design.md` (approved 2026-12-07). It builds on spec §2, §5 and §6 of `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`, and on the "For later tasks" section of `docs/superpowers/specs/2026-12-06-repository-functions-design.md`.

## Global Constraints

- **Branch:** work on `feat/sync-worker` (already created, design committed). Never commit to `main` or touch `production`.
- **Scope:** only `packages/sync/src/` and `packages/db-tests/` change.
  - No migration, no Dexie `version()` change, no `packages/shared` change.
  - The only dependency changes are dev dependencies of `packages/db-tests`: `"@coauthor/sync": "workspace:*"` and `"fake-indexeddb": "6.2.8"`, both approved in the design. Anything else: stop and ask.
- **No Supabase import** anywhere in `packages/sync`. **No role logic:** apply what the server returns.
- **Batch size 50**, in `createdAt` order. **Pull limit default 500.** **Interval default 30 000 ms.** **Outbox debounce default 100 ms.**
- **Lock name:** `` `coauthor-sync:${db.name}` ``.
- **`attempts` is incremented in the transaction that picks a batch, before `transport.push` is called.** Combining in `outbox.ts` relies on it.
- **Matching entries to rows** is by entity and `entityId`, never by `entityId` alone (`document` and `userState` entries share the document ID).
- **Nothing in the worker clears `conflict`.** Writing server values to a row in `conflict` keeps `syncState: 'conflict'`. A rejection sets `conflictReason` to the newer reason.
- **Wire → local:** convert every server row with `toCamelKeys` from `@coauthor/shared`, in `pull.ts` and `push.ts` only.
- **Local removal of a document** reuses `removeDocumentLocally` and `removalTables` from `documents.ts`, and so clears both content docs inside the same transaction.
- **Timers in tests:** never fake `setTimeout` or `setImmediate`, because that stalls `fake-indexeddb`. Worker tests pass small `intervalMs` and `debounceMs` values and wait with `vi.waitFor`.
- **Code style:** named exports, no `any`, `GLOSSARY.md` terms.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test` passes, with `pnpm supabase start` running, and `pnpm format:check` is clean.

## Review Focus

1. **A rename typed while a batch is in flight for the same document.** Expected: the in-flight result does not overwrite the newer local title, because the new entry protects the row. Task 2, test `does not overwrite a row a newer entry protects`.
2. **A page that lists a document in both `documents` and `removed`** (access lost after the row changed). Expected: the document is gone after the page. Task 3, test `removed wins over a row in the same page`.
3. **An applied `userState.set` whose result row is `null`** (the state row was deleted on the server). Expected: only the state row is removed; the document and its grants stay. Task 2, test `a null state row removes only the state row`.
4. **51 pending entries.** Expected: two batches, 50 then 1, sent in `createdAt` order, and all 51 resolved in one run. Task 2, test `sends 51 entries as two batches in order`.
5. **Sign-out during a run** (`syncMeta.userId` removed or changed between send and apply). Expected: nothing is written, the entries stay in the outbox, and `syncNow` resolves. Task 5, test `a user switch mid-run writes nothing`.

---

### Task 1: Transport, test kit and protected rows

**Files:**

- Create: `packages/sync/src/transport.ts`, `packages/sync/src/protection.ts`
- Modify: `packages/sync/src/records.ts` (the `SyncMeta` union), `packages/sync/src/errors.ts`, `packages/sync/src/testing.ts`
- Test: `packages/sync/src/protection.test.ts`

**Interfaces:**

- Produces, in `transport.ts`:
  - `type SyncTransport = { push(batch: PushBatch): Promise<PushResults>; pull(cursor: number, limit: number): Promise<PullResponse> }`
  - `class SyncAuthError extends Error` (its `name` is `'SyncAuthError'`).
- Produces, in `records.ts`: `SyncMeta` gains `| { key: 'restoreConflicts'; value: RestoreConflict[] }`, with `type RestoreConflict = { documentId: Uuid; reason: RejectionReason }`.
- Produces, in `errors.ts`: `class UserChangedError extends Error`. It is internal: thrown when `syncMeta.userId` differs from the run's user.
- Produces, in `protection.ts`:
  - `type ProtectedRows = { documents: Set<Uuid>; allGrantsOf: Set<Uuid>; grants: Set<string>; userStates: Set<Uuid> }`. `grants` holds `grantEntityId` keys. `allGrantsOf` holds the document IDs whose every grant is protected (pending purge or leave).
  - `protectedRows(db: LocalDatabase, userId: Uuid, except?: ReadonlySet<Uuid>): Promise<ProtectedRows>`. It reads the outbox inside the caller's transaction and skips entries whose `mutationId` is in `except`. It applies the design's "Protected rows" table exactly.
  - `isGrantProtected(p: ProtectedRows, resourceId: Uuid, principalId: Uuid): boolean`
  - `assertUser(db: LocalDatabase, userId: Uuid): Promise<void>`. It throws `UserChangedError` unless `syncMeta.userId` equals `userId`.
- Produces, in `testing.ts`:
  - `serverDocument(overrides?: Partial<DocumentRow>): DocumentRow`, `serverGrant(overrides: Partial<AccessGrantRow> & { resource_id; principal_id }): AccessGrantRow`, `serverUserState(overrides: Partial<DocumentUserStateRow> & { user_id; document_id })`, `serverProfile(overrides?: Partial<ProfileRow>): ProfileRow`. These are snake_case rows with `change_seq` set.
  - `page(overrides?: Partial<PullPage>): PullPage`: an empty last page (`has_more: false`, `cursor: 100`).
  - `fakeTransport(handlers?: Partial<SyncTransport>): SyncTransport & { pushed: PushBatch[]; pulled: number[] }`. It records calls. The default `push` throws `'unexpected push'`, and the default `pull` returns `page({ cursor })`.
  - `fakeLocks(): Pick<LockManager, 'request'>`: an in-memory FIFO lock that honors `options.signal`.

- [ ] **Step 1: Write the failing tests** in `protection.test.ts`, one per row of the design's table:
  - `a document entry protects the document only`: a rename entry protects `documents` but not that document's state row.
  - `a create also protects its owner grant`: after `createDocument`, `isGrantProtected(p, id, userId)` is true.
  - `purge and leave protect the document, all its grants and the state row`.
  - `a grant entry protects the grant it names`: after `shareDocument`, the grant to that principal is protected, and other grants on the document are not.
  - `a transfer protects both grants`: the new owner's grant and the user's own.
  - `a state entry protects only the state row`: after `setStarred`, `userStates` has the document and `documents` does not.
  - `except leaves out the given entries`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/sync test protection`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `transport.ts`, the `SyncMeta` key, `UserChangedError`, `protection.ts` and the test kit.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/sync test protection && pnpm --filter @coauthor/sync typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): transport interface and protected rows`.

### Task 2: Push

**Files:**

- Create: `packages/sync/src/push.ts`
- Test: `packages/sync/src/push.test.ts`

**Interfaces:**

- Consumes: `protectedRows`, `isGrantProtected`, `assertUser`, `fakeTransport` and the server-row fixtures from Task 1; `removeDocumentLocally` and `removalTables` from `documents.ts`; `grantEntityId` from `context.ts`.
- Produces:
  - `pickBatch(db: LocalDatabase, max = 50): Promise<OutboxEntry[]>`: the first `max` entries by `createdAt` (any `attempts`), with `attempts` incremented, in one transaction.
  - `pushAll(db: LocalDatabase, transport: SyncTransport, userId: Uuid): Promise<void>`. It loops pick, push and apply until the outbox is empty.
    - On a transport error, it writes `lastError` (the error message) to the batch's entries and rethrows. `SyncAuthError` is rethrown as is.
    - On mismatched results (different length or `mutation_id` order), it records `lastError` on the entries and throws `PushResultMismatchError`, applying nothing.
    - It throws `UserChangedError` (from `assertUser`, inside the apply transaction) without writing.
  - `class PushResultMismatchError extends Error`, internal.

- [ ] **Step 1: Write the failing tests** in `push.test.ts`. Seed rows with the 1.4 repository functions, so entries and rows match what the app writes.
  - **Batching:**
    - `increments attempts before sending`: `push` asserts that every entry in the batch already has `attempts: 1` in the database when it is called.
    - `sends 51 entries as two batches in order`: `pushed.length === 2`, sizes 50 and 1, and the `mutation_id`s are in `createdAt` order. The outbox is empty afterwards.
  - **Transport failures:**
    - `a transport error leaves every entry with lastError`: a second `pushAll` re-sends the same `mutation_id`s first.
    - `mismatched results apply nothing`: results in reversed order leave the rows and the outbox unchanged except `attempts` and `lastError`.
  - **Applied results:**
    - `applied: replaces the row and marks it synced`: a rename result with `version: 4` and `title: 'Server'` gives the local row `title: 'Server'`, `version: 4` and `syncState: 'synced'`.
    - `applied: a grant adopts the server id`.
    - `applied null: removes the document and its content`: assert that the document, its grants, its state row and `contents` are all gone.
    - `a null state row removes only the state row` (Review Focus 3).
  - **Rejected results:**
    - `rejected with a row: server values, conflict and reason`.
    - `rejected null on a document clears it`: a `trashed` entry with reason `forbidden` and `row: null` removes the document as above.
    - `rejected null create stays as a conflict`: the document and its owner grant are `conflict` with reason `invalid`, and its content is kept.
  - **Protected rows and conflicts:**
    - `does not overwrite a row a newer entry protects` (Review Focus 1): `renameDocument('Mine')`, pick the batch, then `renameDocument('Newer')` (appended, since the first was sent), then apply the first result with `title: 'Mine'`. The local title is `'Newer'`, and the second entry is still queued.
    - `a rejection on a protected row still marks conflict`.
    - `a lower version is not written`: a local row at `version: 6`, and an applied result at `version: 5`, leave the row unchanged.
    - `conflict survives an applied result`: a row in `conflict` with reason `forbidden` gets server values and stays `conflict`/`forbidden`.
  - **Follow-on rows:**
    - `create applied: owner grant becomes synced`.
    - `transfer: previous owner's grant unprotected after it resolves`: assert through `protectedRows`.
    - `purge applied: the document stays removed even if a row comes back`.
    - `purge rejected: cursor set to 0 and restoreConflicts recorded`: `syncMeta` cursor is `0` and `restoreConflicts` is `[{ documentId, reason: 'owner_rule' }]`.
    - `leave rejected: the user's grant is written as conflict, cursor 0`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/sync test push`. Expected: FAIL.
- [ ] **Step 3: Implement `push.ts`** per the design's "Push" and "Applying a push result". Apply a batch in one transaction over `removalTables(db)`. Build `protectedRows` once per batch with `except` = the `mutationId`s already applied in this batch, and add each one after applying it.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/sync test push`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): push the outbox and apply results`.

### Task 3: Pull

**Files:**

- Create: `packages/sync/src/pull.ts`
- Test: `packages/sync/src/pull.test.ts`

**Interfaces:**

- Consumes: Task 1, plus `removeDocumentLocally` and `removalTables`.
- Produces:
  - `applyPage(db: LocalDatabase, userId: Uuid, page: PullPage, opts: { advanceCursor: boolean }): Promise<{ skipped: boolean; documentIds: Uuid[]; removed: Uuid[] }>`. One transaction. It writes `page.cursor` only when `advanceCursor` is true and nothing was skipped. It marks the documents listed in `restoreConflicts` as `conflict` when they arrive, and removes those entries from the list.
  - `pullAll(db: LocalDatabase, transport: SyncTransport, userId: Uuid, limit: number): Promise<'done' | 'held' | 'reset'>`. It pages until `has_more` is false (`'done'`), stops at the first page that skipped a row (`'held'`), or returns `'reset'` on `reset_required` without writing. Transport errors propagate.

- [ ] **Step 1: Write the failing tests** in `pull.test.ts`:
  - **Rows:**
    - `puts documents, grants, state and profiles as synced`, converted to camelCase (`allowCopies`, `changeSeq`).
    - `a pulled grant replaces the local one and its id`, keyed by (resource, principal).
    - `keeps conflict when writing server values`.
  - **Protected rows:**
    - `skips a protected row and holds the cursor`: after a pending rename, the pulled title is not written, `skipped` is true, and the cursor is unchanged.
    - `pullAll stops at a held page`: two pages queued, the first one skipping; `pulled` has one call and the result is `'held'`.
  - **Removed IDs:**
    - `removed clears metadata and both content docs`.
    - `removed skips a protected document and holds the cursor`.
    - `removed keeps a rejected create`: `conflict` with `changeSeq: null`.
    - `removed wins over a row in the same page` (Review Focus 2).
  - **Profile cleanup:**
    - `cleanup keeps own profile and profiles named by grants, revoked grants and grantedBy`, and deletes an unnamed one.
  - **Cursor:**
    - `the cursor commits with its page`: a page whose apply fails (a forced throw in the transaction) leaves the cursor and every row unchanged.
    - `restoreConflicts marks the returned document and empties the list`.
    - `pages until has_more is false`: three pages, cursor equals the last page's.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/sync test pull`. Expected: FAIL.
- [ ] **Step 3: Implement `pull.ts`** per the design's "Pull". Within a page, apply the puts first, then `removed`, then the profiles, then the cleanup, then the cursor.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/sync test pull`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): pull and apply pages`.

### Task 4: Reset

**Files:**

- Create: `packages/sync/src/reset.ts`
- Test: `packages/sync/src/reset.test.ts`

**Interfaces:**

- Consumes: `pushAll` (Task 2), `applyPage` (Task 3).
- Produces: `resetAll(db: LocalDatabase, transport: SyncTransport, userId: Uuid, limit: number): Promise<'done' | 'held'>`. It pushes, pulls from 0 with `advanceCursor: false`, and collects returned IDs (in `documents` and not in a later `removed`). If any page was skipped it returns `'held'` without the finish step. Otherwise the finish transaction drops each unreturned, unprotected document that is not a rejected create, then writes the last page's cursor.

- [ ] **Step 1: Write the failing tests** in `reset.test.ts`:
  - `pushes before pulling`: the order of the `pushed` and `pulled` calls.
  - `a failed push leaves the cursor and pulls nothing`.
  - `drops documents not returned, with content`.
  - `keeps protected documents and rejected creates`.
  - `a document returned then removed in a later page is dropped`.
  - `an interrupted reset keeps the old cursor`: the second page's pull throws, and the cursor is still the original value.
  - `a skipped page means no finish`: nothing is dropped, and the result is `'held'`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/sync test reset`. Expected: FAIL.
- [ ] **Step 3: Implement `reset.ts`.**
- [ ] **Step 4: Run** `pnpm --filter @coauthor/sync test reset`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): reset from the sync horizon`.

### Task 5: The worker

**Files:**

- Create: `packages/sync/src/worker.ts`
- Modify: `packages/sync/src/index.ts`, `packages/sync/src/index.test.ts`
- Test: `packages/sync/src/worker.test.ts`

**Interfaces:**

- Consumes: `pushAll`, `pullAll`, `resetAll`, `SyncAuthError`, `UserChangedError`, `fakeLocks`, `fakeTransport`.
- Produces (all exported from `@coauthor/sync`):

```ts
type SyncWorkerOptions = {
  intervalMs?: number; // 30_000
  debounceMs?: number; // 100
  pullLimit?: number; // 500
  locks?: Pick<LockManager, 'request'>; // navigator.locks; start() throws if neither
  events?: EventTarget | null; // globalThis when it has addEventListener, else null
};
type SyncWorker = {
  start(): void;
  stop(): Promise<void>;
  syncNow(): Promise<void>;
  readonly lastError: Error | null;
};
function createSyncWorker(
  db: LocalDatabase,
  transport: SyncTransport,
  options?: SyncWorkerOptions,
): SyncWorker;
```

Also export `SyncTransport` and `SyncAuthError`.

The run algorithm:

1. Read `userId`, and return if there is none.
2. `pushAll`.
3. `pullAll`. On `'reset'`, call `resetAll`.
4. Catch every error into `lastError`:
   - `SyncAuthError` also sets `paused`.
   - `UserChangedError` ends the run quietly.
   - Rethrow only `Dexie.DatabaseClosedError`.

`syncNow()` clears `paused`.

- [ ] **Step 1: Write the failing tests** in `worker.test.ts`. Use real timers, `intervalMs: 50` and `debounceMs: 10`.
  - **Lock:**
    - `only the lock holder runs`: two workers on one database share one `fakeLocks()`. After both `start()`, only the first's transport sees calls; the second's `syncNow()` resolves without calling its transport.
    - `takes over when the holder stops`: after `await first.stop()`, the second runs within `vi.waitFor`.
    - `start throws without a lock manager`: `locks: undefined`, with `navigator.locks` absent in Node.
  - **Runs:**
    - `syncNow pushes then pulls`.
    - `one run at a time; a trigger during a run causes exactly one more`: `push` blocks on a promise; call `syncNow()` 3 times, release, and expect 2 runs.
    - `a user switch mid-run writes nothing` (Review Focus 5): `push` changes `syncMeta.userId` before resolving. The outbox still has the entry, and `syncNow` resolves.
  - **Pausing and errors:**
    - `SyncAuthError pauses until syncNow`: after the error, the interval and an outbox write cause no push calls (waiting 3 intervals); `syncNow()` then pushes.
    - `errors are recorded, not thrown`: `syncNow` resolves, and `lastError.message` matches the transport's error.
  - **Triggers:**
    - `runs on interval, focus and online`: use an `EventTarget` for `events`; dispatching `focus` and `online` each cause a run.
    - `an outbox write triggers one debounced run`: 3 quick `renameDocument` calls lead to 1 push with 1 entry.
    - `stop removes triggers and waits for the run`.
  - `stop withdraws a waiting lock request`: the second worker, still waiting, stops; after the first stops, the second never runs.
  - In `index.test.ts`, assert the new exports.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/sync test worker`. Expected: FAIL.
- [ ] **Step 3: Implement `worker.ts`.**
  - **Lock:** `locks.request(name, { signal }, () => heldUntilStop)`. Triggers are set up inside the callback.
  - **Outbox trigger:** `liveQuery(() => db.outbox.filter((e) => e.attempts === 0).count())`. Schedule a debounced run when the count rises.
  - **Interval:** skip the tick when `navigator.onLine === false`.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/sync test && pnpm --filter @coauthor/sync typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): the sync worker, one per origin`.

### Task 6: Integration tests against local Supabase

**Files:**

- Modify: `packages/db-tests/package.json`. Add devDependencies `"@coauthor/sync": "workspace:*"` and `"fake-indexeddb": "6.2.8"`, then run `pnpm install`.
- Modify: `packages/db-tests/tsconfig.json`. Add `"DOM"` to `lib` if typecheck needs it for `@coauthor/sync`'s types.
- Create: `packages/db-tests/src/sync-worker.test.ts`

**Interfaces:**

- Consumes: `createSyncWorker`, `createLocalDatabase`, the repository functions (from `@coauthor/sync`); `applyAs`, `pullAs` and `currentCursor` (`mutations.ts`); `createUser`, `sql` and `uniqueEmail` (`harness.ts`).
- Test-local helpers:
  - `deviceFor(userId)`: a new `LocalDatabase` with a unique name, signed in by writing `syncMeta.userId`. Its worker uses `transport = { push: (b) => applyAs(userId, b), pull: (c, l) => pullAs(userId, c, l) }`, and a lock whose `request` calls the callback at once.
  - Each test runs `await worker.syncNow()` explicitly and never calls `start()`.

- [ ] **Step 1: Write the tests** in `sync-worker.test.ts`. Import `'fake-indexeddb/auto'` first.
  - `create, rename and share reach the collaborator`: A creates, renames to `'Plan'`, and shares with B as `editor`, then syncs. After B syncs, B has the document titled `'Plan'`, both grants, and A's profile. A's rows are all `synced`.
  - `a forbidden change ends as a conflict with the server row`: B (editor) trashes. After B syncs, the document has `deletedAt: null`, `syncState: 'conflict'` and `conflictReason: 'forbidden'`.
  - `revoking clears the collaborator's device`: after A revokes B and B syncs, B has no document row and no `contents` rows for it.
  - `a purge wins over an unsent rename`: A trashes and purges; B renames without syncing, then syncs. The document is gone from B.
  - `a lost response is re-sent and resolves once`: wrap B's transport so the first `push` calls `applyAs`, then throws. After a second `syncNow()`, the outbox is empty and the title is right.
  - `a rejected leave restores the document as a conflict`: A (owner) calls `leaveDocument`. After A syncs, the document is back, with `conflictReason: 'owner_rule'`.
  - `reset drops a document whose tombstone is gone`:
    1. B syncs, and A revokes B.
    2. Delete B's revoked grant row with `sql` and raise `sync_horizon` above B's cursor.
    3. B syncs, and the document is gone.
    4. In `finally`, restore the `sync_horizon` value saved before, as `pull.test.ts` does.
- [ ] **Step 2: Run** `pnpm supabase start` (if it isn't running), then `pnpm --filter @coauthor/db-tests test sync-worker`. Expected: PASS. A failure here is a bug in Tasks 2–5 or a design gap. Fix the bug; for a design gap, stop and report.
- [ ] **Step 3: Run the definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: all pass.
- [ ] **Step 4: Commit** `test(db-tests): sync worker against local Supabase`.
