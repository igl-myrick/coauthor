# Repository functions and outbox (task 1.4): design

Status: approved by the maintainer · 2026-12-06

This is task 1.4 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It adds one function per mutation op in `packages/sync`. Each function writes the local row and its outbox entry in one Dexie transaction, and combines unsent entries as spec §6.1 describes. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

Every create, rename, organize or delete in the UI goes through these functions (CLAUDE.md: "All metadata writes go through repository functions in `packages/sync`"). The UI never waits on the network, so each function's change to the local database is the result the user sees. The outbox records the same change for the sync worker (1.5) to push later. These functions decide what a pushed batch contains, and the document list (2.2) and every later UI task call them.

## Goals

- One exported function for each of the 11 ops in spec §6.2, named for what the user does (see "Functions").
- **One transaction per call.** Each call changes the local rows and appends or combines its outbox entry in a single Dexie read-write transaction. Either all of it commits or none of it does.
- **Combining (spec §6.1).** A new `userState.touch` replaces an unsent `userState.touch` for the same document. A new `document.update` merges into an unsent `document.update` for the same document. Entries already sent are never changed.
- **A strict order in the outbox**, so the sync worker sends entries in the order they were made (see "Outbox order").
- **Clearing in the same transaction.** "Delete forever" (purge) and leave remove the document's metadata and content on this device in the transaction that queues the op (spec §2; ADR 0005).

## Non-goals

- Push, pull, applying push results, conflict marking, Web Locks, retry (1.5).
- Dismissing a conflict, and "Retry"/"Discard" for a rejected create (later UI tasks). 1.5 or the UI task that shows conflicts adds these.
- Online-only operations (invites, share links, `authorize_copy`, account deletion). These are TanStack Query RPCs, not outbox ops.
- Building initial content for a copy (copy flow, later).
- React hooks. The UI calls these functions directly.

## Anti-goals

- **No role checks on the client.** No code here decides whether the user may do something: no role is computed in TypeScript (CLAUDE.md), and the server rejects what isn't allowed. The UI hides controls the user's role doesn't permit, using `effective_role`, a server function whose results reach the device through pull. **(maintainer, 2026-12-06)**
- **Never send an entry twice, never lose one.** Combining must never touch an entry the worker may already have sent.
- **No network calls.** Nothing here imports the Supabase client.

## Approaches (maintainer picked 1, 2026-12-06)

|                | Approach                                                                                                                                    | Trade-off                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1 (chosen)** | One plain function per op, taking `db` first (`renameDocument(db, id, title)`), with one shared internal `enqueue` that holds all combining | Names say what the user does, and combining lives in one place. `db` is passed on every call, which is fine with one database per app.                                         |
| 2              | `createRepository(db)` returns the same functions with `db` bound, and lets tests inject a clock and an ID generator                        | An extra layer and a React context. Vitest's fake timers already control `Date.now()`, which `uuidv7()` uses, so injection buys little.                                        |
| 3              | One generic `mutate(db, op, payload)` with a table of local effects                                                                         | The UI would have to build server payloads: IDs, `ownerGrantId`, `*ChangedAt`. These functions should hide those, and one generic signature types each op's arguments loosely. |

## Design

### Shared rules

- **The signed-in user** is `syncMeta.userId`, read inside the transaction. If it is missing, the call throws `NotSignedInError` and writes nothing. **(call)**
- **Time** is `new Date().toISOString()`, read once per call and used for every timestamp that call writes. IDs come from `uuidv7()`.
- **A missing row.** A call on a document that is not in `db.documents` throws `DocumentNotFoundError` and writes nothing. `revokeAccess` also throws it when the grant is missing, and `transferOwnership` when either grant is missing. The UI only offers these actions on rows it shows, so this signals a bug or a race with a pull, not a normal case. **(call)**
- **Sync state.** Each row a call changes gets `syncState: 'pending'`. A row already in `'conflict'` keeps `'conflict'` and its `conflictReason` until it is dismissed (spec §6.3: "until the user dismisses it"), and its new entry is still queued. **(call)**
- **`baseVersion`** is the local row's `version` when the entry is made, or `null` for a row this call creates. For a transfer it is the new owner's grant's `version`. Personal state has no `version` column, so `userState` entries always send `null`, and a state row created locally has no `version`. A document or grant created locally has `version: 0` and `changeSeq: null` until the server row replaces it. Server rows start at 1, and a `version` mismatch never rejects (spec §6.3). **(call)**
- **`updatedAt`** on a changed document or grant is set to the call's time. The server sets its own, which replaces this one when the result arrives.
- **No role checks** (anti-goal above). The functions also check no lifecycle state: for example, renaming a trashed document is queued, and the server rejects it as `trashed`. The UI never offers it. The one exception is `recordOpened` (below).

### Outbox entity IDs

`entityId` names the local row an entry is for. 1.5 uses it to find "other pending entries for that row" (spec §6.3). **(maintainer, 2026-12-06)**

| Entity      | `entityId`                                             |
| ----------- | ------------------------------------------------------ |
| `document`  | the document ID                                        |
| `grant`     | `${resourceId}:${principalId}`                         |
| `userState` | the document ID (the user is always the signed-in one) |

`grant.transferOwnership` changes two grants. Its `entityId` is the **new owner's** grant, because that is the row the server returns in its result (`_mutation_row` in `20261205000400_mutations.sql`). Pull brings back the server's copy of the previous owner's demoted grant.

### Outbox order

The worker sends entries in `createdAt` order (spec §6.3). Two calls in the same millisecond would get the same `createdAt`. Dexie then orders ties by `mutationId`, and a UUIDv7's bits within one millisecond are random, so a rename could be sent before the create it depends on. `enqueue` therefore gives each new entry a `createdAt` strictly later than the newest entry in the outbox: the call's time, or the newest entry's time plus 1 ms if that is not later. It reads the newest entry inside the same transaction, and Dexie runs read-write transactions on the outbox one at a time, even across tabs, so two tabs can't take the same value. **(call)**

### Combining

An entry is **unsent** while `attempts === 0`. The 1.5 worker increments `attempts` in the transaction that picks an entry for a batch, before sending it. So an entry that has `attempts === 0` inside a repository transaction cannot be in flight. **(maintainer, 2026-12-06; 1.5 must keep this.)**

- **`document.update`** merges into the document's **newest** `document` entry (entity `document`, same `entityId`; entries for its grants or state don't count) only when that entry is an unsent `document.update`. The later patch's fields win. The merged entry keeps its `mutationId`, `createdAt` and `baseVersion`. If any other entry for that document was made after it (a trash, say), the new update is appended instead, so the server never sees the rename moved past a later change. **(maintainer, 2026-12-06)**
- **`userState.touch`** replaces the payload of the document's unsent `userState.touch`, wherever that entry is in the outbox, keeping its `mutationId` and `createdAt`. Moving it doesn't matter: the server takes `greatest(...)` and no other op touches `last_opened_at`. **(call)**
- Nothing else combines. In particular, a rename is never folded into an unsent `document.create` (spec §6.1 doesn't allow it), and `userState.set` entries are never merged.

### Functions

All take `db: LocalDatabase` first and return `Promise<void>` unless noted. "Pending" means `syncState: 'pending'` under the rules above.

| Function                                                        | Op                                                | Local change                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createDocument(db, { title, allowCopies? })` → `Promise<Uuid>` | `document.create`                                 | Inserts the document (`allowCopies` defaults to `true`, null timestamps, `version: 0`), plus an owner grant with a new `id` (the payload's `ownerGrantId`), `principalId` and `grantedBy` the user, matching what `_m_document_create` writes. Both pending. Content is not touched; it initializes lazily (CLAUDE.md). Returns the new ID.                                                                                           |
| `renameDocument(db, id, title)`                                 | `document.update` `{ patch: { title } }`          | Sets `title`. Combines.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `setAllowCopies(db, id, allowCopies)`                           | `document.update` `{ patch: { allowCopies } }`    | Sets `allowCopies`. Combines.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `trashDocument(db, id)`                                         | `document.trash`                                  | Sets `deletedAt` to now and `deletedBy` to the user.                                                                                                                                                                                                                                                                                                                                                                                  |
| `restoreDocument(db, id)`                                       | `document.restore`                                | Clears `deletedAt` and `deletedBy`.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `purgeDocument(db, id)`                                         | `document.purge`                                  | Deletes the document row, every local grant on it, the user's state row for it, and both of its content docs (`clearPersistence`). **(maintainer, 2026-12-06: clear at once, option A.)**                                                                                                                                                                                                                                             |
| `shareDocument(db, id, principalId, role)`                      | `grant.set`                                       | Upserts the grant by (resource, principal). If it exists (live or revoked), sets `role`, clears `revokedAt`, sets `grantedBy` to the user and `sourceLinkId` to null (as `_m_grant_set` does on every upsert), and keeps its `id`, which goes in the payload; `baseVersion` is its `version`. If not, creates it with a new `id`, `grantedBy` the user, `sourceLinkId: null`, `version: 0`. `role` is typed `Exclude<Role, 'owner'>`. |
| `revokeAccess(db, id, principalId)`                             | `grant.revoke`                                    | Sets `revokedAt` to now. Keeps the row: revoked grants still name profiles (spec §6.4).                                                                                                                                                                                                                                                                                                                                               |
| `leaveDocument(db, id)`                                         | `grant.leave`                                     | Same removal as purge: document row, its grants, the user's state row, both content docs (spec §2: leaving clears at once).                                                                                                                                                                                                                                                                                                           |
| `transferOwnership(db, id, toPrincipalId)`                      | `grant.transferOwnership`                         | Sets the user's grant to `editor`, and the target's to `owner` with `sourceLinkId: null`, matching `_m_grant_transfer_ownership`. Both pending.                                                                                                                                                                                                                                                                                       |
| `setStarred(db, id, starred)`                                   | `userState.set` `{ starred, starredChangedAt }`   | Upserts the user's state row (defaults: not starred, not archived, null timestamps) and sets `starred` and `starredChangedAt` to now.                                                                                                                                                                                                                                                                                                 |
| `setArchived(db, id, archived)`                                 | `userState.set` `{ archived, archivedChangedAt }` | Same, for `archived`.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `recordOpened(db, id)`                                          | `userState.touch` `{ openedAt }`                  | Sets `lastOpenedAt` to the later of the stored value and now, compared as instants, not strings: pulled timestamps have microseconds and `+00:00`, local ones milliseconds and `Z`. Combines. **Does nothing for a trashed document**: opening a document in Trash doesn't update Recent (spec §2), and this keeps that rule in one place. **(call)**                                                                                 |

The names follow `GLOSSARY.md`: share, revoke, leave, transfer, trash, restore, purge, starred, archive.

**Transactions.** Each call's transaction includes the tables it touches, plus `outbox` and `syncMeta`. `purgeDocument` and `leaveDocument` also include `contentTables(db)` and call `clearPersistence(db, id)` inside it (ADR 0005). Purge and leave delete grants by `[resourceType+resourceId]` and the state row by `[userId+documentId]`.

**Exports.** Each function and both error classes are exported from `@coauthor/sync`. `enqueue` stays internal.

### Files

- `packages/sync/src/outbox.ts`: `enqueue` (ordering and combining), internal.
- `packages/sync/src/documents.ts`, `grants.ts`, `userState.ts`: the functions, grouped by entity.
- `packages/sync/src/errors.ts`: `NotSignedInError`, `DocumentNotFoundError`.
- Tests next to each file (Vitest + `fake-indexeddb`, as CLAUDE.md requires for outbox logic).
- `packages/sync/src/index.ts`: exports.

No migration, no Dexie version change, no shared-type change, no new dependency. **(These would each need a notice or approval; none is expected.)**

## Tests

- Each function: the local rows after the call, and exactly one outbox entry with the right op, entity, `entityId`, payload and `baseVersion`.
- **Atomicity:** if the transaction fails partway (for example, a forced error after the row write), neither the row change nor the outbox entry is kept.
- **Combining:**
  - two renames merge into one entry with the later title, keeping the first `baseVersion`;
  - a rename after a trash is appended, not merged;
  - an entry with `attempts > 0` is never changed;
  - `setAllowCopies` then `renameDocument` merge into one patch with both fields;
  - two `recordOpened` calls leave one touch with the later time.
- **Order:** several calls within one fake-timer millisecond give strictly increasing `createdAt` in call order.
- **Purge and leave:** metadata, grants, the user's state row and both content rows (with `y-dexie`'s update rows) are gone after the call. A forced failure rolls back all of them.
- **Errors:** no `userId` and a missing document each throw and write nothing.
- **`recordOpened`** on a trashed document writes nothing.
- **Conflict rows** stay in `'conflict'` after a new write, and the entry is still queued.

## Left to the builder

- Internal helper shapes, and how the tests build fixture rows.
- Error messages.
- Whether `enqueue` takes the whole entry or the op and payload.

## For later tasks

- **1.5** must increment `attempts` in the transaction that picks a batch, before sending, since combining relies on it.
- **1.5: rows a pending entry changed but doesn't name.** Spec §6.4 protects only rows with pending entries from pulled values, and some changes here touch rows no entry's `entityId` names. 1.5 must protect these too, from push results and from pulls:
  - **Documents removed on this device.** After `purgeDocument` or `leaveDocument`, a pull before the push still returns the document and its grants, and the results of earlier entries (an unsent rename, say) carry the document row. Neither may write it back while the purge or leave entry is pending. Only that entry's own result decides: a rejected purge or leave brings the row back as a conflict (option A), and an applied one leaves it removed.
  - **The previous owner's grant after a transfer.** The entry names the new owner's grant, so a pull before the push could undo the local demotion and show two owners. Treat both grants as pending while the transfer is. After it, the result carries the new owner's grant and pull carries the previous owner's.
  - **The owner grant from `createDocument`.** It is written pending, but the `document.create` entry names the document, and its result carries only the document row. The grant follows its document's create entry: an applied result or a pull makes it synced, a rejection marks it `conflict`, and "Discard" deletes it along with the document.
- **1.5: matching entries to rows.** `document` and `userState` entries both use the document ID as `entityId`. Find "other pending entries for that row" (spec §6.3) by `[entity, entityId]`, a prefix query on the `[entity+entityId+op]` index, never by `entityId` alone.
- **1.5: a replaced touch keeps its place.** "Combining" says no other op touches `last_opened_at`, but `grant.leave` and `grant.revoke` delete the state row on the server. A replaced `userState.touch` keeps its old `createdAt`, so it can come before a later leave for the same document. That is safe only while a left document cannot reappear locally, and so cannot be touched again, until its leave entry is resolved ("Documents removed on this device" above).
