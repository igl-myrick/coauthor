# Repository Functions and Outbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One function per mutation op in `packages/sync`. Each writes the local rows and its outbox entry in one Dexie transaction, with spec §6.1's combining and a strict outbox order.

**Architecture:**

- `context.ts` reads the signed-in user and the call's time, and decides each changed row's sync state.
- `outbox.ts` holds the one internal `enqueue`, which owns entry order and all combining.
- `documents.ts`, `grants.ts` and `userState.ts` hold the public functions, one Dexie read-write transaction each.
- Purge and leave share one local-removal helper, which clears content through `@coauthor/editor/persistence` inside that transaction.

**Tech Stack:** TypeScript, Dexie 4 (`dexie@4.4.7`), `fake-indexeddb@6.2.8`, Vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-06-repository-functions-design.md` (approved 2026-12-06). It builds on spec §2, §5, §6.1–6.3 of `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` and on ADR 0005.

## Global Constraints

- **Branch:** work on `feat/repository-functions`, which is already created from `origin/main`. Never commit to `main` or touch `production`.
- **Scope:** only `packages/sync/src/` changes.
  - No dependency, migration, Dexie version, or `packages/shared` change. If one seems needed, stop and ask.
  - No Supabase client and no network calls.
  - No role checks: no code here decides what a role allows.
- **Time and IDs:** each call reads its time once, with `new Date().toISOString()`, and uses it for every timestamp that call writes. IDs come from `uuidv7()` in `@coauthor/shared`.
- **Fake timers:** tests fake only the clock, with `vi.useFakeTimers({ toFake: ['Date'] })`. Faking `setTimeout` or `setImmediate` stalls `fake-indexeddb`.
- **Unsent entries:** an entry is unsent while `attempts === 0`. Combining only ever changes unsent entries.
- **`entityId`:**
  - document entries: the document ID;
  - grant entries: `${resourceId}:${principalId}`;
  - userState entries: the document ID.
  - A transfer uses the new owner's grant.
- **Sync state:** a row a call changes gets `syncState: 'pending'`. A row already in `'conflict'` keeps `'conflict'` and its `conflictReason`.
- **Code style:** named exports, no `any`, and the `GLOSSARY.md` terms.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test` passes, with `pnpm supabase start` running for `packages/db-tests`, and `pnpm format:check` is clean.

## Review Focus

1. **Two changes in the same millisecond**, such as a create followed at once by a rename. Expected: they are sent in the order they were made. Task 1, test `orders entries made in the same millisecond`.
2. **A worker sending while the user keeps typing.** Expected: an entry with `attempts > 0` is never merged into or replaced. Task 1, tests `appends a rename when the newest update was sent` and `appends a touch when the earlier one was sent`.
3. **A failure partway through a call**, such as quota or a closed database. Expected: no row change without its entry, and no entry without its row change. Task 2, test `writes nothing when the outbox write fails`; Task 3, test `rolls back purge entirely`.
4. **A pulled `lastOpenedAt` in Postgres format** (`2026-12-06T10:00:00.123456+00:00`) that is later than now. Expected: it is kept, because the values are compared as instants, not strings. Task 5, test `keeps a later pulled time in Postgres format`.
5. **Sharing again with someone whose grant came from a share link, or was revoked.** Expected: the same local row is reused with its `id`; `revokedAt` and `sourceLinkId` are cleared, and `grantedBy` becomes the user. Task 4, test `revives a revoked link grant as a direct one`.

---

### Task 1: Context, errors and `enqueue`

**Files:**

- Create: `packages/sync/src/errors.ts`, `packages/sync/src/context.ts`, `packages/sync/src/outbox.ts`
- Create: `packages/sync/src/testing.ts`. These are test fixtures; it is not exported from `index.ts`.
- Test: `packages/sync/src/outbox.test.ts`

**Interfaces:**

- Produces, in `errors.ts`:
  - `class NotSignedInError extends Error`
  - `class DocumentNotFoundError extends Error`, with constructor `(documentId: string)`. Both set `name` to their class name.
- Produces, in `context.ts`:
  - `currentUserId(db: LocalDatabase): Promise<Uuid>`: reads `syncMeta` key `'userId'`, and throws `NotSignedInError` if it is missing.
  - `timestamp(): Timestamp`
  - `pending(row?: SyncFields): SyncFields`: returns the row's `syncState` and `conflictReason` when it is `'conflict'`, otherwise `{ syncState: 'pending' }`. Spread it after the other fields; for a new row, call it with no argument.
  - `grantEntityId(resourceId: Uuid, principalId: Uuid): string`
- Produces, in `outbox.ts`:
  - `type NewEntry`: a union over `MutationOp` of `{ op; entityId: string; payload: MutationPayloads[op]; baseVersion: number | null }`.
  - `enqueue(db: LocalDatabase, entry: NewEntry, now: Timestamp): Promise<void>`. It must run inside a transaction that includes `db.outbox`, and it derives `entity` from the op's prefix.
- Produces, in `testing.ts`:
  - `signIn(db, userId?: Uuid): Promise<Uuid>`
  - `seedDocument(db, overrides?: Partial<DocumentRecord>): Promise<DocumentRecord>`: a synced row with `version: 3`.
  - `seedGrant(db, overrides: Partial<AccessGrantRecord> & { resourceId; principalId }): Promise<AccessGrantRecord>`: synced, `role: 'editor'`, `version: 2`.
  - `seedUserState(db, overrides: { userId; documentId } & Partial<DocumentUserStateRecord>)`
  - `outboxEntries(db): Promise<OutboxEntry[]>`: sorted by `createdAt`.

- [ ] **Step 1: Write the failing tests** in `outbox.test.ts`. Each test calls `enqueue` inside `db.transaction('rw', db.outbox, …)`.
  - `appends an entry with entity, attempts 0 and the given time`
  - `orders entries made in the same millisecond`: with `Date` faked and frozen, `enqueue` 3 times with the same `now`. The 3 `createdAt` values are strictly increasing, 1 ms apart, in call order.
  - `stays after an entry with a later createdAt`: put an existing entry 5 s ahead of `now`. The new entry's `createdAt` is that time plus 1 ms.
  - `merges a rename into the newest unsent update`:
    - first `{ title: 'A' }` with baseVersion 3, then `{ allowCopies: false }` with baseVersion 4, then `{ title: 'B' }`.
    - Result: one entry whose patch is `{ title: 'B', allowCopies: false }`, with the first entry's `mutationId`, `createdAt` and `baseVersion: 3`.
  - `appends a rename after a later trash`: update, then trash, then update gives 3 entries.
  - `ignores other entities when merging`: an update, then a `userState.touch` for the same ID, then an update gives 1 update entry and 1 touch entry.
  - `appends a rename when the newest update was sent`: set `attempts: 1` on the first entry, and expect 2 entries, the first unchanged.
  - `replaces an unsent touch`: two touches give 1 entry, with the second `openedAt`, the first `mutationId` and the first `createdAt`.
  - `appends a touch when the earlier one was sent`
  - `pending keeps a conflict` and `currentUserId throws NotSignedInError when signed out`

- [ ] **Step 2: Run `pnpm --filter @coauthor/sync test`.** Expected: FAIL, because the modules are missing.

- [ ] **Step 3: Implement `errors.ts`, `context.ts`, `testing.ts` and `outbox.ts`.**
  - **Order:** the newest entry is `db.outbox.orderBy('createdAt').last()`. Its `createdAt` plus 1 ms is used whenever it is not earlier than `now`.
  - **Rename merge:** the document's newest `document` entry is the max-`createdAt` entry from `where('[entity+entityId+op]').between(['document', id, Dexie.minKey], ['document', id, Dexie.maxKey])`. Merge only if it is a `document.update` with `attempts === 0`, and shallow-merge the `patch`.
  - **Touch:** look the entry up with `.equals(['userState', id, 'userState.touch'])` and filter for `attempts === 0`.

- [ ] **Step 4: Run `pnpm --filter @coauthor/sync test`.** Expected: PASS.

- [ ] **Step 5: Commit** with `feat(sync): order and combine outbox entries`.

### Task 2: Document create, update, trash and restore

**Files:**

- Create: `packages/sync/src/documents.ts`
- Test: `packages/sync/src/documents.test.ts`

**Interfaces:**

- Consumes: Task 1, all of it.
- Produces:
  - `createDocument(db, input: { title: string; allowCopies?: boolean }): Promise<Uuid>`
  - `renameDocument(db, id: Uuid, title: string): Promise<void>`
  - `setAllowCopies(db, id: Uuid, allowCopies: boolean): Promise<void>`
  - `trashDocument(db, id: Uuid): Promise<void>`
  - `restoreDocument(db, id: Uuid): Promise<void>`
- Transaction tables: `documents, accessGrants, outbox, syncMeta`.

- [ ] **Step 1: Write the failing tests.**
  - `createDocument stores the document, its owner grant and one entry`. Check that:
    - the returned ID is UUIDv7;
    - the document has `title`, `allowCopies: true`, `createdAt === updatedAt === now`, null `contentEditedAt`, `deletedAt`, `deletedBy` and `purgedAt`, `version: 0`, `changeSeq: null` and `syncState: 'pending'`;
    - the grant has `role: 'owner'`, `principalId` and `grantedBy` set to the user, `sourceLinkId: null`, `revokedAt: null`, `version: 0` and pending;
    - the entry is `{ op: 'document.create', entity: 'document', entityId: id, payload: { id, title, allowCopies: true, ownerGrantId: grant.id }, baseVersion: null, attempts: 0 }`;
    - no `contents` row exists for `id`.
  - `createDocument keeps allowCopies false`
  - `renameDocument sets the title and sends baseVersion`: on a seeded document, the entry has `payload: { id, patch: { title } }` and `baseVersion: 3`, and `updatedAt` is now.
  - `setAllowCopies then renameDocument send one patch`
  - `trashDocument sets deletedAt and deletedBy`, and `restoreDocument clears them`
  - `keeps a conflict row in conflict`: renaming a `syncState: 'conflict'`, `conflictReason: 'forbidden'` row keeps both fields and still queues the entry.
  - `throws DocumentNotFoundError and writes nothing` for each of rename, trash and restore on an unknown ID.
  - `throws NotSignedInError when signed out` for `createDocument`.
  - `writes nothing when the outbox write fails`: add `db.outbox.hook('creating', () => { throw new Error('full'); })`. `createDocument` rejects, and both tables are empty.

- [ ] **Step 2: Run `pnpm --filter @coauthor/sync test`.** Expected: the new tests FAIL.

- [ ] **Step 3: Implement `documents.ts`.** One internal helper loads the document inside the transaction and throws `DocumentNotFoundError` if it is missing; the four update functions use it.

- [ ] **Step 4: Run `pnpm --filter @coauthor/sync test`.** Expected: PASS.

- [ ] **Step 5: Commit** with `feat(sync): create, rename, trash and restore documents locally`.

### Task 3: Purge and leave

**Files:**

- Modify: `packages/sync/src/documents.ts`
- Create: `packages/sync/src/grants.ts`, containing `leaveDocument` only; Task 4 adds the rest.
- Test: `packages/sync/src/removal.test.ts`

**Interfaces:**

- Consumes: Task 1; `clearPersistence` and `contentTables` from `@coauthor/editor/persistence`.
- Produces:
  - `purgeDocument(db, id: Uuid): Promise<void>`
  - `leaveDocument(db, id: Uuid): Promise<void>`
  - In `documents.ts`, the internal `removeDocumentLocally(db, id: Uuid, userId: Uuid): Promise<void>`. It must run inside a transaction that includes `documents`, `accessGrants`, `documentUserState` and `...contentTables(db)`. It deletes:
    - the document row;
    - the grants with `[resourceType+resourceId]` equal to `['document', id]`;
    - the `documentUserState` row `[userId, id]`;
    - both content docs, via `clearPersistence(db, id)`.
- Purge's entry: `{ op: 'document.purge', entityId: id, payload: { id }, baseVersion: doc.version }`.
- Leave's entry: `{ op: 'grant.leave', entityId: grantEntityId(id, userId), payload: { resourceId: id }, baseVersion: ownGrant?.version ?? null }`.

- [ ] **Step 1: Write the failing tests.** Seed content the way `database.test.ts` does (its `newYDoc` and `attachPersistence`), for both `id` and `` `${id}:comments` ``, then detach.
  - `purgeDocument removes metadata, grants, state and content`. Afterwards:
    - no document row;
    - no grants on `id`;
    - no state row;
    - no `contents` rows for either key;
    - 0 rows in `$contents.doc_updates` for either key;
    - one `document.purge` entry.
  - `leaveDocument removes the same and queues grant.leave`: the entity is `'grant'`, and the entityId is `` `${id}:${userId}` ``.
  - `leaves other documents alone`
  - `rolls back purge entirely`: use an outbox `creating` hook that throws. Everything above is still there, content included.
  - `throws DocumentNotFoundError` for both functions on an unknown ID.

- [ ] **Step 2: Run `pnpm --filter @coauthor/sync test`.** Expected: the new tests FAIL.

- [ ] **Step 3: Implement `removeDocumentLocally`, `purgeDocument` and `leaveDocument`.** Transaction tables: `documents, accessGrants, documentUserState, outbox, syncMeta, ...contentTables(db)`.

- [ ] **Step 4: Run `pnpm --filter @coauthor/sync test`.** Expected: PASS.

- [ ] **Step 5: Commit** with `feat(sync): purge and leave clear the document on this device at once`.

### Task 4: Share, revoke and transfer

**Files:**

- Modify: `packages/sync/src/grants.ts`
- Test: `packages/sync/src/grants.test.ts`

**Interfaces:**

- Consumes: Task 1, and the document-loading helper from Task 2 (export it from `documents.ts` for internal use; `index.ts` does not export it).
- Produces:
  - `shareDocument(db, id: Uuid, principalId: Uuid, role: Exclude<Role, 'owner'>): Promise<void>`
  - `revokeAccess(db, id: Uuid, principalId: Uuid): Promise<void>`
  - `transferOwnership(db, id: Uuid, toPrincipalId: Uuid): Promise<void>`
- Transaction tables: `documents, accessGrants, outbox, syncMeta`.

- [ ] **Step 1: Write the failing tests.**
  - `shareDocument creates a grant`:
    - the grant has a UUIDv7 `id`, `role`, `grantedBy` set to the user, `sourceLinkId: null`, `revokedAt: null`, `version: 0`, `createdAt === updatedAt === now`, and is pending;
    - the entry is `{ op: 'grant.set', entity: 'grant', entityId: `${id}:${principalId}`, payload: { id: grant.id, resourceId: id, principalId, role }, baseVersion: null }`.
  - `revives a revoked link grant as a direct one`:
    - seed a grant with `revokedAt` set, `sourceLinkId` set and `grantedBy` someone else;
    - afterwards there is still 1 grant, with the same `id`, the new `role`, `revokedAt: null`, `sourceLinkId: null`, `grantedBy` the user;
    - the entry has `payload.id` set to the seeded ID and `baseVersion: 2`.
  - `revokeAccess sets revokedAt and keeps the row`: the entry is `grant.revoke`, `payload: { resourceId, principalId }`, `baseVersion: 2`.
  - `transferOwnership swaps the roles`:
    - the user's grant becomes `editor` and the target's becomes `owner` with `sourceLinkId: null`, and both are pending;
    - the one entry has `entityId` set to the target's key, `payload: { resourceId, toPrincipalId }`, and `baseVersion` set to the target grant's version.
  - `throws DocumentNotFoundError`:
    - for all three functions on an unknown document;
    - for `revokeAccess` with no grant;
    - for `transferOwnership` when either grant is missing.

- [ ] **Step 2: Run `pnpm --filter @coauthor/sync test`.** Expected: the new tests FAIL.

- [ ] **Step 3: Implement the three functions in `grants.ts`.**

- [ ] **Step 4: Run `pnpm --filter @coauthor/sync test`.** Expected: PASS.

- [ ] **Step 5: Commit** with `feat(sync): share, revoke and transfer locally`.

### Task 5: Starred, archived and opened

**Files:**

- Create: `packages/sync/src/userState.ts`
- Test: `packages/sync/src/userState.test.ts`

**Interfaces:**

- Consumes: Task 1, and the document-loading helper from Task 2.
- Produces:
  - `setStarred(db, id: Uuid, starred: boolean): Promise<void>`
  - `setArchived(db, id: Uuid, archived: boolean): Promise<void>`
  - `recordOpened(db, id: Uuid): Promise<void>`
- Transaction tables: `documents, documentUserState, outbox, syncMeta`. `baseVersion` is always `null`, and state rows have no `version`.
- A new state row starts as `{ userId, documentId, starred: false, starredChangedAt: null, archived: false, archivedChangedAt: null, lastOpenedAt: null, changeSeq: null }`, then pending.

- [ ] **Step 1: Write the failing tests.**
  - `setStarred creates the state row`:
    - the row has `starred: true` and `starredChangedAt` set to now, with archived at its default;
    - the entry is `{ op: 'userState.set', entity: 'userState', entityId: id, payload: { documentId: id, starred: true, starredChangedAt: now }, baseVersion: null }`. The payload has no `archived` key.
  - `setArchived updates an existing row and keeps starred`
  - `recordOpened sets lastOpenedAt and queues a touch`
  - `recordOpened twice leaves one touch with the later time`: advance the faked clock between the two calls.
  - `keeps a later pulled time in Postgres format`:
    - seed `lastOpenedAt: '2099-01-01T00:00:00.123456+00:00'`;
    - after `recordOpened`, the row's value is unchanged;
    - a touch is still queued with `openedAt` set to now. The server takes `greatest`, so this is harmless.
  - `recordOpened does nothing for a trashed document`: no row change and no entry.
  - `throws DocumentNotFoundError` for all three functions on an unknown ID.

- [ ] **Step 2: Run `pnpm --filter @coauthor/sync test`.** Expected: the new tests FAIL.

- [ ] **Step 3: Implement `userState.ts`.** Compare times with `Date.parse`.

- [ ] **Step 4: Run `pnpm --filter @coauthor/sync test`.** Expected: PASS.

- [ ] **Step 5: Commit** with `feat(sync): star, archive and record opens locally`.

### Task 6: Exports and definition of done

**Files:**

- Modify: `packages/sync/src/index.ts`
- Test: `packages/sync/src/index.test.ts`

**Interfaces:**

- Produces: `@coauthor/sync` exports these, and not `enqueue` or the `testing.ts` helpers:
  - the 13 functions: `createDocument`, `renameDocument`, `setAllowCopies`, `trashDocument`, `restoreDocument`, `purgeDocument`, `shareDocument`, `revokeAccess`, `leaveDocument`, `transferOwnership`, `setStarred`, `setArchived`, `recordOpened`;
  - `NotSignedInError` and `DocumentNotFoundError`.

- [ ] **Step 1: Write the failing test `exports the repository functions and nothing internal`.** It imports `* as sync from './index'` and checks that:
  - the 13 functions and 2 error classes are defined;
  - `enqueue`, `signIn` and `removeDocumentLocally` are undefined.

- [ ] **Step 2: Run it.** Expected: FAIL.

- [ ] **Step 3: Re-export the 13 functions and 2 error classes by name** (`export { createDocument, … } from './documents'`, and so on) in `index.ts`. Don't use `export *` for these modules: they also export internal helpers that other files in the package use.

- [ ] **Step 4: Run the full definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`, with `pnpm supabase start` running. Expected: all pass.

- [ ] **Step 5: Commit** with `feat(sync): export the repository functions`.
