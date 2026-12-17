# Rejected Changes Implementation Plan (task 4.9)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A change the server rejects is shown until the user dismisses it, naming the change and the reason, and a rejected new document can be retried or discarded.

**Architecture:** `packages/sync` records each rejection in a new local table, `rejectedChanges`, in the transaction that applies the push result; the row itself takes the server's value as `synced`. `syncState: 'conflict'` is left only on a document whose create was rejected. In `apps/web`, a badge on list rows and a banner in the open document open one dialog, which reads the table live.

**Tech Stack:** TypeScript, Dexie 4.4.7, React, TanStack Router, Zustand, ply, Lucide, Vitest, `fake-indexeddb`, React Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-rejected-changes-design.md` (approved 2026-12-16). Below, "the design" means this file.

## Global Constraints

- **Branch:** `feat/rejected-changes`, in the main checkout. Never commit to `main` or touch `production`.
- **Files:** `packages/sync`, `packages/db-tests`, `apps/web`, and the docs named here. Nothing in `supabase/`, `apps/server`, `packages/shared` or `packages/editor`. Anything else: stop and ask.
- **No** Postgres migration, new dependency or content schema change. The Dexie change is a **new** `version(2)` block; `version(1)` is not edited.
- **Data:** read Dexie through live queries; never copy rows into Zustand or a Query cache. Write only through `packages/sync`. No code computes a role.
- **A rejected create** is always tested with `isRejectedCreate` (`conflict` **and** `version === 0`), never with `changeSeq` or `syncState` alone.
- **Exact copy** (dialog, banners, words for changes and reasons, announcements, failures): the design's text and its two word tables. `{title}` is always `displayTitle(title)`.
- **Words:** `GLOSSARY.md`. Code and comments say "rejected change", never "conflict", except for the `syncState` value.
- **Styling:** ply per `PLY.md`, plus custom CSS on ply and `--co-*` variables only. Touch targets at least 44 px on phones. Focus outlines stay.
- **Test commands:**
  - sync: `pnpm --filter @coauthor/sync exec vitest run <file>`
  - web: `pnpm --filter @coauthor/web exec vitest run --project unit <file>`
  - database: `pnpm --filter @coauthor/db-tests exec vitest run src/sync-worker.test.ts` (needs `pnpm supabase start`)
- **Done when:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` and `pnpm test:e2e` pass.

## Review Focus

1. **The user repeats the change and it works this time** (renames again after getting access back): the new value stays, and dismissing the old notice doesn't touch it. Pinned in Task 2.
2. **Retry pressed twice quickly, or in two tabs:** one create is queued. Pinned in Task 2.
3. **Many rejected changes after a long time offline:** the dialog scrolls, and its buttons can still be reached on a phone. Pinned in Task 7.
4. **A very long title without spaces** in the rename line: it wraps, and nothing scrolls sideways. Pinned in Task 7.
5. **The document goes while its dialog is open** (access revoked by a pull): the dialog closes, and focus isn't lost to the page body. Pinned in Task 4.

## File Structure

| File                                                     | Responsibility                                                              |
| -------------------------------------------------------- | --------------------------------------------------------------------------- |
| `packages/sync/src/records.ts`                           | `RejectedChange`, `isRejectedCreate`; `SyncMeta` without `restoreConflicts` |
| `packages/sync/src/database.ts`                          | `version(2)`: the table and the upgrade                                     |
| `packages/sync/src/rejected.ts` (new)                    | Records a rejection; Dismiss, Retry, Discard                                |
| `packages/sync/src/push.ts`, `pull.ts`, `reset.ts`       | Server values as `synced`; orphans dropped after a full pull                |
| `packages/sync/src/documents.ts`, `context.ts`           | Removal clears rejected changes; `pending` keeps only a rejected create     |
| `apps/web/src/rejected/rejected-words.ts` (new)          | A rejected change → its words                                               |
| `apps/web/src/rejected/use-rejected-changes.ts` (new)    | Live reads: what a document has, with its words                             |
| `apps/web/src/rejected/NotSavedDialog.tsx`, `.css` (new) | The dialog, with Dismiss, Retry and Discard                                 |
| `apps/web/src/rejected/NotSavedBadge.tsx`, `.css` (new)  | The list row's badge                                                        |
| `apps/web/src/rejected/discard.ts` (new)                 | Discards a document; leaves it first when it is open                        |
| `apps/web/src/shell/AppAnnouncement.tsx` (new)           | Says something that outlasts the screen it came from                        |
| `apps/web/src/documents/*`                               | Badge, row menu and the `discard` row action                                |
| `apps/web/src/editor/*`                                  | Banners, status line, hidden Share                                          |
| `apps/web/src/sharing/*`                                 | Grants without `conflict`                                                   |
| `apps/web/e2e/rejected-changes.e2e.ts` (new)             | The path in a browser                                                       |

---

### Task 1: Record rejected changes

**Files:** Create `packages/sync/src/rejected.ts`, `packages/sync/src/rejected.test.ts`. Modify `records.ts`, `database.ts`, `context.ts`, `documents.ts`, `grants.ts`, `userState.ts`, `push.ts`, `pull.ts`, `reset.ts`, `testing.ts` in `packages/sync/src`. Test: also `database.test.ts`, `documents.test.ts`, `outbox.test.ts`, `push.test.ts`, `pull.test.ts`, `reset.test.ts`, `removal.test.ts`, `session.test.ts`, and `packages/db-tests/src/sync-worker.test.ts`.

**Interfaces — produces:**

```ts
// records.ts
/** An op whose rejection can be recorded: a rejected create is its document, and an open is nothing lost. */
export type RejectableOp = Exclude<MutationOp, 'document.create' | 'userState.touch'>;

/** A change the server rejected, until the user dismisses it. */
export type RejectedChange = {
  [Op in RejectableOp]: {
    mutationId: Uuid;
    documentId: Uuid;
    op: Op;
    payload: MutationPayloads[Op];
    reason: RejectionReason;
    /** When the user made it: the outbox entry's `createdAt`, which always increases. */
    changedAt: Timestamp;
  };
}[RejectableOp];

/** Whether the server rejected this document's create, so it has never had it. */
export function isRejectedCreate(
  document: Pick<DocumentRecord, 'syncState' | 'version'> | null | undefined,
): boolean; // syncState === 'conflict' && version === 0

// database.ts
declare readonly rejectedChanges: Table<RejectedChange, Uuid>;
// this.version(2).stores({ rejectedChanges: 'mutationId, documentId' }).upgrade(…)

// context.ts
/** `'pending'`, unless the row is a rejected create, which keeps its `conflict` and reason. */
export function pending(document?: DocumentRecord): SyncFields;

// rejected.ts, internal to the package
/** Records the rejection, unless it needs no notice (design, "What a rejection does"). */
export async function recordRejection(
  db: LocalDatabase,
  entry: OutboxEntry,
  reason: RejectionReason,
): Promise<void>;
```

`RestoreConflict` and `SyncMeta`'s `restoreConflicts` are removed. `SyncFields` keeps all three states until Task 3. Grant and user-state writes call `pending()` with no argument.

- [ ] **Step 1: Write the failing tests for recording**, in `rejected.test.ts`. Move `push.test.ts`'s `respond`, `applied` and `rejected` helpers to `testing.ts` (as `respond`, `appliedResult`, `rejectedResult`) and use them in both files. Each case makes the change on a synced, shared document the user owns, then pushes with the answer given.

| Change by the user                       | Answer                        | `rejectedChanges`                                                                                | The row                                     |
| ---------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `renameDocument(id, 'Mine')`             | `forbidden`, server row       | one: `op: 'document.update'`, `payload.patch.title: 'Mine'`, `documentId`, `reason`, `changedAt` | server title, `synced`, no `conflictReason` |
| `trashDocument`                          | `forbidden`, server row       | one                                                                                              | `deletedAt: null`, `synced`                 |
| `trashDocument`                          | `trashed`, trashed server row | none                                                                                             | trashed, `synced`                           |
| `trashDocument`                          | `forbidden`, `null`           | none                                                                                             | gone, with its grants, state and content    |
| `shareDocument` with a new person        | `trashed`, `null`             | one, with `principalId` and `role`                                                               | no grant for them                           |
| `shareDocument`, an editor made viewer   | `forbidden`, server grant     | one                                                                                              | `role: 'editor'`, `synced`                  |
| `revokeAccess`                           | `not_found`, `null`           | none                                                                                             | no grant                                    |
| `revokeAccess`                           | `forbidden`, server grant     | one                                                                                              | live, `synced`                              |
| `transferOwnership`                      | `invalid`, server grant       | one                                                                                              | target `editor`, `synced`; cursor 0         |
| `setStarred(id, true)`, no state row yet | `trashed`, `null`             | one                                                                                              | no state row                                |
| `recordOpened`                           | `forbidden`, `null`           | none                                                                                             | no state row                                |
| `purgeDocument`                          | `forbidden`, server row       | one                                                                                              | document back, `synced`; cursor 0           |
| `leaveDocument`                          | `owner_rule`, own grant       | one                                                                                              | grant `synced`; cursor 0                    |

And these named tests:

```ts
it('keeps two rejections on one document');
// Rename, then trash, both 'forbidden': two records; by changedAt, ['document.update', 'document.trash'].

it('records a rejection on a row a newer change protects, and keeps the newer value');
// As push.test.ts's "a rejection on a protected row": title 'Newer', syncState 'pending', one record.

it('records nothing for a document removed while its change was being sent');
// Inside the push handler, remove the document with removeDocumentLocally; then answer
// shareDocument's entry 'forbidden', null: no records.

it('keeps what the user did to a rejected create');
// createDocument 'Plan', rename to 'Renamed', setStarred true, recordOpened, trashDocument,
// shareDocument(other). Create: 'invalid', null; everything else: 'not_found', null.
// The document: title 'Renamed', version 0, syncState 'conflict', conflictReason 'invalid',
// deletedAt null, deletedBy null. State row: starred, lastOpenedAt set. Owner grant: role
// 'owner', syncState 'pending'. No grant for `other`. Records: only the grant.set, 'not_found'.
// Both content rows are still there.

it('a rejected transfer on a rejected create leaves the user its owner');
// createDocument, share, transfer, all rejected: own grant role 'owner'; no grant for the other.

it('a later rename of a rejected create stays and records nothing');
// A second push, 'not_found', null: the new title, conflictReason still 'invalid', no records.
```

- [ ] **Step 2: Write the failing tests for the rest.**
  - `pull.test.ts`: replace the `restoreConflicts` tests with `a full pull drops rejected changes whose document is not here` (a record for a document the pull doesn't return goes; one for a returned document stays; one on a rejected create stays), `a pull that skipped a row drops none` and `an ordinary pull drops none`. `keeps conflict when writing server values` becomes `a pulled row is synced, whatever it was`, with no `conflictReason` left. The rejected-create tests seed `version: 0`.
  - `reset.test.ts`: the rejected create is seeded with `version: 0`. Add: a document in `conflict` with `version: 3` and `changeSeq: null` that isn't returned is dropped.
  - `removal.test.ts`: `removing a document deletes its rejected changes`, and keeps another document's.
  - `session.test.ts`: `clearLocalData` empties `rejectedChanges`.
  - `outbox.test.ts`, `documents.test.ts`: `pending(doc)` and a rename keep `conflict` and its reason at `version: 0`, and give `pending` with no `conflictReason` at `version: 3`.
  - `push.test.ts`: tests that expect `conflict` or `restoreConflicts` change to the values in Step 1. `a stale grant keeps its values and its conflict` and `conflict survives an applied result` now expect `synced` and no `conflictReason`. `an applied null result keeps a rejected create and its reason` stays.
  - `database.test.ts`, the upgrade. Open a plain `Dexie` with `contentAddon` and a copy of `version(1)`'s stores, seed it, close it, then open `createLocalDatabase` with the same name:

```ts
it('upgrades version 1: old conflicts are cleared and rejected creates kept', async () => {
  // Seeded: `renamed` (conflict 'forbidden', version 3, changeSeq null) with a grant and a state
  // row, both in conflict; `created` (conflict 'invalid', version 0) with its owner grant in
  // conflict; a content row for each document; syncMeta `restoreConflicts`.
  expect(await db.documents.get(renamed)).toMatchObject({ syncState: 'synced' });
  expect(await db.documents.get(renamed)).not.toHaveProperty('conflictReason');
  expect(await db.documents.get(created)).toMatchObject({
    syncState: 'conflict',
    conflictReason: 'invalid',
  });
  // created's owner grant: 'pending'. renamed's grant and state row: 'synced'. None of the three
  // has a conflictReason.
  expect(await db.syncMeta.get('restoreConflicts')).toBeUndefined();
  expect(await db.contents.count()).toBe(2);
  expect(await db.rejectedChanges.count()).toBe(0);
});
```

- [ ] **Step 3:** Run the sync test command with no file. Expected: FAIL.
- [ ] **Step 4: Implement the types, table and upgrade.** The upgrade deletes `restoreConflicts` by key and rewrites only rows whose `syncState` is `conflict`, found through the `syncState` index. `removalTables` gains `db.rejectedChanges`, and `removeDocumentLocally` deletes by `documentId`.
- [ ] **Step 5: Implement recording.**
  - `applyResult` writes the row first and then calls `recordRejection` if the result was rejected, so "the document isn't on this device" is judged after any removal. `document.purge` and `grant.leave` are exempt from that test.
  - `recordRejection` is the only code that knows the design's "Not recorded" table.
  - `settled`, `markConflict` and `restoreLater` go. A written row is `{ syncState: 'synced' }`, and a local row kept because it is newer loses its `conflictReason`. A protected row is left alone.
  - A `null` row for a `document.*` or `userState.*` entry removes nothing while the document is at `version` 0.
  - A rejected `document.create` sets its document, if it is still here, to `conflict` with the reason, and `deletedAt` and `deletedBy` to null. Its owner grant becomes role `owner`, `pending`.
  - `applyPage`, when `endsFullPull` is set and nothing was skipped, deletes rejected changes whose document isn't in `db.documents`, after `removed` is applied.
- [ ] **Step 6: Update `packages/db-tests`.**
  - `a forbidden change ends as a conflict with the server row` becomes `a forbidden change is recorded, and the row is the server's`: `synced`, one `document.trash` record, `forbidden`.
  - `a rejected leave restores the document as a conflict` becomes `a rejected leave brings the document back and is recorded`: `synced`, one `grant.leave` record, `owner_rule`.
  - Add `a share of a document trashed elsewhere is recorded`: A has two devices. The first trashes the document and syncs. The second, not yet synced, shares it with a third user and then syncs: one `grant.set` record, `trashed`, and no grant for that user.
- [ ] **Step 7:** Run the sync and database test commands, then `pnpm typecheck` and `pnpm lint`. Expected: PASS.
- [ ] **Step 8:** Commit: `feat(sync): record rejected changes in their own table`

### Task 2: Dismiss, Retry and Discard

**Files:** Modify `packages/sync/src/rejected.ts`, `packages/sync/src/index.ts`. Test: `packages/sync/src/rejected.test.ts`.

**Interfaces:**

- Consumes: `isRejectedCreate`, `RejectedChange` (Task 1); `enqueue`, `removeDocumentLocally`, `removalTables`.
- Produces, exported by name from `index.ts`:

```ts
/** Forgets these rejected changes. IDs already gone are ignored. */
export function dismissRejectedChanges(
  db: LocalDatabase,
  mutationIds: readonly Uuid[],
): Promise<void>;
/** Sends a rejected create again, as the document is now. False: it isn't one, so nothing was done. */
export function retryCreate(db: LocalDatabase, id: Uuid): Promise<boolean>;
/** Removes a rejected create and its content from this device. False: it isn't one, so nothing was done. */
export function discardRejectedCreate(db: LocalDatabase, id: Uuid): Promise<boolean>;
```

- [ ] **Step 1: Write the failing tests.** A helper, `rejectedCreate()`, creates 'Plan' with content and has its create rejected as `invalid`.

| Test name                                               | Do                                                                                              | Expect                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dismiss forgets only the given changes`                | Two records; dismiss one, twice                                                                 | The other stays; no error                                                                                                                                                                                                                                                                               |
| `dismissing leaves a later successful change alone`     | A rename rejected; a rename to 'Again' applied; dismiss                                         | Title 'Again', `synced`                                                                                                                                                                                                                                                                                 |
| `retry sends the document as it is now`                 | Rejected create, starred and opened; rename to 'Final', its entry unsent; `retryCreate`         | `true`. Ops in order: `document.create`, `userState.set`, `userState.touch`. The create has the same `id` and `ownerGrantId`, title 'Final' and a new `mutationId`; the star has the stored `starredChangedAt`, the touch the stored `lastOpenedAt`. Document, grant and state row `pending`, no reason |
| `retry queues only the create when nothing else is set` | No state row                                                                                    | Ops: `['document.create']`                                                                                                                                                                                                                                                                              |
| `retry twice queues one create`                         | `Promise.all` of two calls                                                                      | One `true`, one `false`; one create queued                                                                                                                                                                                                                                                              |
| `a retry the server accepts syncs the document`         | Retry; answer `applied`, version 1                                                              | `synced`, version 1; no records                                                                                                                                                                                                                                                                         |
| `a retry while a rename is being sent records nothing`  | Inside the push handler for a rename, call `retryCreate`; answer the rename `not_found`, `null` | The document is `pending` with its title; no records; the create is still queued                                                                                                                                                                                                                        |
| `retry keeps rejected shares`                           | A rejected share on it; retry                                                                   | The record stays                                                                                                                                                                                                                                                                                        |
| `discard leaves nothing`                                | Content, a state row, a rejected share and an unsent rename; discard                            | `true`; the document, grants, state and content are gone; no outbox entries or records for it                                                                                                                                                                                                           |
| `retry and discard refuse a document the server has`    | `conflict` with `version: 3`, `changeSeq: null`; and a plain synced document                    | `false`; nothing changed or queued                                                                                                                                                                                                                                                                      |

- [ ] **Step 2:** Run the sync test command on `src/rejected.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Each function is one transaction. Retry deletes this document's entries with `attempts === 0` whose op is `document.*` or `userState.*`, and reads the owner grant's `id` from its local row. `userState.set` carries starred and archived each only when its `*ChangedAt` is set. Discard deletes every outbox entry of the document, sent or not, matched by `payload.id`, `payload.resourceId` or `payload.documentId`.
- [ ] **Step 4:** Run the sync test command with no file, `pnpm typecheck` and `pnpm lint`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(sync): dismiss rejected changes; retry or discard a rejected create`

### Task 3: The share dialog shows who has access

**Files:** Modify `packages/sync/src/records.ts` (types), `apps/web/src/sharing/collaborators.ts`, `CollaboratorList.tsx`, `AddPeople.tsx`, `use-invites.ts`, `link-use.ts` and `OpenShareDialog.tsx`, and `apps/web/src/documents/document-list.ts` (comments only). Test: their existing test files.

**Interfaces — produces:**

```ts
// records.ts: only a document can be in conflict.
export type SyncState = 'synced' | 'pending';
export type SyncFields = { syncState: SyncState };
/** `conflict`: the server rejected the document's create, for `conflictReason`. */
export type DocumentSyncFields = {
  syncState: SyncState | 'conflict';
  conflictReason?: RejectionReason;
};
export type DocumentRecord = CamelKeys<DocumentRow> & DocumentSyncFields;

// context.ts: `pending()` gives SyncFields; `pending(document)` gives DocumentSyncFields.

// collaborators.ts
/** Whether a grant makes its principal a collaborator: it is live. */
export function isCollaboratorGrant(grant: AccessGrantRecord): boolean; // revokedAt === null
```

- [ ] **Step 1: Change the tests.** Delete the cases that seed a grant in `conflict` and expect `Not saved` or its exclusion (in `CollaboratorList`, `AddPeople`, `ManageCollaborators`, `collaborators`, `link-use`, `use-invites` and `document-list`). Add:
  - `ManageCollaborators.test.tsx`, `after a rejected role change the person keeps their controls`: a live, synced editor grant and a `grant.set` record in `rejectedChanges`. Their role button is there, and there is no `Not saved` text.
  - `AddPeople.test.tsx`, `someone whose share was rejected can be added again`: a record for them and no grant. The search result has an `Add {name}` button.
  - `ShareDialog.test.tsx`, `the dialog closes when the document's create is rejected`: open it on a `pending`, `version: 0` document, then set the row to `conflict`. The dialog goes.
- [ ] **Step 2:** Run the web test command on `src/sharing src/documents`. Expected: the new `ShareDialog` test FAILS. The other two pin behavior that may already pass.
- [ ] **Step 3: Implement.** Narrow the types and follow the type errors. `OpenShareDialog`'s `gone` also covers `isRejectedCreate(document)`.
- [ ] **Step 4:** Run the sync and web test commands with no file, `pnpm typecheck` and `pnpm lint`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): the share dialog shows who has access, not rejected changes`

### Task 4: The dialog and its words

**Files:** In `apps/web/src/rejected/`, create `rejected-words.ts`, `use-rejected-changes.ts`, `NotSavedDialog.tsx`, `NotSavedDialog.css`, and the tests `rejected-words.test.ts`, `use-rejected-changes.test.tsx`, `NotSavedDialog.test.tsx`.

**Interfaces:**

- Consumes: `RejectedChange`, `isRejectedCreate`, `dismissRejectedChanges`, `retryCreate` (Tasks 1 and 2); `ConfirmDialog`, `useKeyedLiveQuery`, `personFor`, `useDocumentRow`, `displayTitle`, `useLayout`.
- Produces:

```ts
// rejected-words.ts
export type RejectedWords = { what: string; why: string };
/** One per thing the change did: an update of both title and copies gives two. */
export function wordsFor(change: RejectedChange, name: string): RejectedWords[];

// use-rejected-changes.ts
/** What a document has to say: its create was rejected, some changes were, or nothing. */
export type NotSaved = 'create' | 'changes' | null;
export function useNotSaved(db: LocalDatabase, document: DocumentRecord): NotSaved; // null while loading

export type RejectedChanges = { mutationIds: Uuid[]; words: RejectedWords[] };
/** Oldest first, equal words once; `mutationIds` covers every change. `undefined` while loading. */
export function useRejectedChanges(
  db: LocalDatabase,
  documentId: Uuid,
): RejectedChanges | undefined;

// NotSavedDialog.tsx
export function NotSavedDialog(props: {
  db: LocalDatabase;
  documentId: Uuid;
  /** Says something once the dialog has closed. */
  announce: (text: string) => void;
  onClose: () => void;
  /** The user confirmed discarding the document. Called after `onClose`. */
  onDiscard: () => void;
  /** Takes focus when what opened the dialog has gone, or is about to. */
  fallbackFocus: () => HTMLElement | null;
}): ReactNode;
```

- [ ] **Step 1: Write the failing word tests.** `rejected-words.test.ts` is a `test.each` with a row for every line of the design's two word tables, `what` and `why` both exact, using `Ben Ito` and the title `Q4 plan`. Include the two-line update, an empty title (`Couldn't rename this document to "Untitled document".`), and star, unstar, archive and unarchive.
- [ ] **Step 2: Write the failing hook tests.** Changes come in `changedAt` order, whatever their IDs. Three changes with the same words show once, and all three IDs are returned. Names: a profile gives its name; a `grant.set` with no profile gives `someone you added`; any other op with no profile, or any op with a deleted profile, gives `Unknown user`.
- [ ] **Step 3: Write the failing dialog tests**, in a small harness with an opener button and a fallback heading.

| Test name                                           | Do                                                                    | Expect                                                                                                                                                            |
| --------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lists each change with its reason`                 | A rename and a share, both `forbidden`                                | A dialog named `Changes not saved to "Q4 plan"`; two list items, each with both lines; its only buttons are Close and Dismiss                                     |
| `Dismiss clears them`                               | Click Dismiss                                                         | No records; `announce('Dismissed')`; `onClose`; focus on the fallback                                                                                             |
| `a change that arrives meanwhile isn't dismissed`   | Hold `db.rejectedChanges.bulkDelete`; add a third record; release     | The third record stays, and the dialog stays open with it                                                                                                         |
| `closing doesn't dismiss` (Close, Escape, backdrop) | Each one                                                              | The records stay; `onClose`; focus on the opener                                                                                                                  |
| `it closes when nothing is left`                    | Delete the records from outside; and, separately, remove the document | `onClose`; focus on the fallback, not on `body`                                                                                                                   |
| `a failed dismiss says so`                          | The delete rejects once; `console.warn` mocked                        | Alert `Couldn't dismiss this. Try again.`; still open                                                                                                             |
| `a rejected create explains itself`                 | `conflict`, `version: 0`                                              | Named `"Q4 plan" isn't saved to the server`; the design's paragraph; Discard and Retry, no Dismiss                                                                |
| `its rejected shares are listed`                    | Plus a `grant.set` record, `not_found`                                | That item, with `The server doesn't have this document.`                                                                                                          |
| `Retry sends it again`                              | Click Retry                                                           | One `document.create` queued; `announce('Trying again')`; `onClose`                                                                                               |
| `a failed retry says so`                            | `db.outbox.add` rejects once                                          | Alert `Couldn't retry this. Try again.`; still a rejected create                                                                                                  |
| `Discard asks first`                                | Discard, Cancel, then Discard and confirm                             | An `alertdialog` named `Discard "Q4 plan"?` with the design's body. After Cancel, nothing has happened and the dialog is open. After confirming, `onDiscard` once |
| `the confirmation goes when the create succeeds`    | While it is open, set the row to `synced`, `version: 1`               | No `alertdialog`; `onDiscard` never called; `onClose`                                                                                                             |
| `Escape in the confirmation closes only it`         | Escape                                                                | The dialog stays open                                                                                                                                             |

- [ ] **Step 4:** Run the web test command on `src/rejected`. Expected: FAIL.
- [ ] **Step 5: Implement.** Follow `OpenShareDialog` for the modal: `showModal` in the ref, the press-and-release backdrop test, and the `event.target === event.currentTarget` checks that keep the nested confirmation's events out. Focus starts on Dismiss, or on Retry. On unmount, close first, then focus the opener, or the fallback when nothing is left to show or the opener isn't connected. Dismiss passes the `mutationIds` shown when it was pressed. Layout: as wide as the share dialog and at most the window's height, with the list scrolling and the buttons outside the scrolling part. Titles wrap (`overflow-wrap: anywhere`). On phones it is a bottom sheet with stacked, full-width, 44 px buttons, as in `ConfirmDialog.css`, whose danger button style Discard reuses.
- [ ] **Step 6:** Run Step 4's command, `pnpm typecheck` and `pnpm lint`. Expected: PASS.
- [ ] **Step 7:** Commit: `feat(web): a dialog that says which changes weren't saved, and why`

### Task 5: In the lists

**Files:** In `apps/web/src/`, create `rejected/NotSavedBadge.tsx`, `rejected/NotSavedBadge.css`, `rejected/discard.ts`. Modify `documents/document-list.ts`, `documents/DocumentList.tsx`, `documents/DocumentListPage.tsx`, `documents/DocumentRowMenu.tsx`, `documents/use-row-actions.ts`, `list/ItemRow.css`. Test: `documents/document-list.test.ts`, `documents/DocumentRowMenu.test.tsx`, `documents/NotSavedRows.test.tsx` (new).

**Interfaces:**

- Consumes: `NotSavedDialog`, `NotSaved` (Task 4); `discardRejectedCreate`, `isRejectedCreate` (Tasks 1 and 2).
- Produces:

```ts
// document-list.ts: DocumentListItem gains
//   /** What its "Not saved" badge is for. */
//   notSaved: NotSaved;

// discard.ts
/** Closes the document's content, then discards it. False: its create isn't rejected (any more). */
export function discardDocument(
  db: LocalDatabase,
  content: Pick<ContentManager, 'discard'>,
  id: Uuid,
): Promise<boolean>;

// NotSavedBadge.tsx
export function NotSavedBadge(props: { title: string; onOpen: () => void }): ReactNode;

// use-row-actions.ts: RowAction gains 'discard'. An action's `write` returns
// Promise<void | boolean>; false means nothing was done: no announcement, and the row stays.
```

- [ ] **Step 1: Write the failing tests.**
  - `document-list.test.ts`: `notSaved` is `'changes'` with a record, `'create'` for a rejected create (with or without records), and `null` otherwise, including for `conflict` with `version: 3`.
  - `DocumentRowMenu.test.tsx`: a rejected create's menu is `['Open']`.
  - `NotSavedRows.test.tsx`, through `renderApp`:

| Test name                                            | Do                                                        | Expect                                                                                                                                     |
| ---------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `the badge is in every list` (each of the six paths) | A document that list holds, with a record                 | A button named `Not saved: "B"` with the visible text `Not saved`                                                                          |
| `it opens the dialog and not the document`           | Click it                                                  | The dialog; the path is unchanged                                                                                                          |
| `dismissing takes the badge away`                    | Dismiss                                                   | No badge; the row stays; status `Dismissed`; focus on the list's heading                                                                   |
| `retrying takes the badge away`                      | A rejected create; Retry                                  | No badge; Star and Share are back in the menu; status `Trying again`                                                                       |
| `discarding removes the row`                         | C, B (a rejected create), A; discard B and confirm        | B is gone from the list and Dexie; `content.calls` has `discard:<B>`, made while B's row existed; status `Discarded "B"`; focus on A's "⋯" |
| `a failed discard says so`                           | `db.documents.delete` rejects once; `console.warn` mocked | Alert `Couldn't discard "B". Try again.`; B is still listed with its badge                                                                 |
| `on a phone the badge is there too`                  | `installMatchMedia(false, 375)`                           | The badge, as a button                                                                                                                     |

- [ ] **Step 2:** Run the web test command on `src/documents`. Expected: FAIL.
- [ ] **Step 3: Implement.** `readDocumentList` reads `rejectedChanges` by `documentId` for the documents the list holds, in the same query. `DocumentListPage` holds the ID its dialog is open for, and renders `NotSavedDialog` with the page's `announce`, the heading as `fallbackFocus`, and an `onDiscard` that runs the `discard` row action, which always takes its row out. `discardDocument` checks `isRejectedCreate` on a fresh read before calling `content.discard`. The badge is `TriangleAlert` at 14 px and the text, in `--co-danger` on a transparent background. `.item-row-badge` gets `position: relative; z-index: 1`, so it sits above the row's link, and the button at least 44 px of touch height on phones.
- [ ] **Step 4:** Run Step 2's command, `pnpm typecheck` and `pnpm lint`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): "Not saved" on document rows`

### Task 6: In the open document

**Files:** In `apps/web/src/`, create `shell/AppAnnouncement.tsx`. Modify `editor/DocumentBanner.tsx`, `editor/DocumentScreen.tsx`, `editor/DocumentStatus.tsx`, `editor/ShareButton.tsx`, `rejected/discard.ts`, `ui-store.ts`, `shell/AppShell.tsx`. Test: `editor/DocumentScreen.test.tsx`, `editor/DocumentStatus.test.tsx`, `editor/DocumentRoute.test.tsx`, `rejected/discard.test.ts` (new).

**Interfaces:**

- Consumes: `useNotSaved`, `NotSavedDialog` (Task 4); `discardDocument` (Task 5).
- Produces:

```ts
// DocumentBanner: BannerKind gains 'changes-rejected' and 'create-rejected' (both TriangleAlert),
// and the props gain `onDetails?: () => void`, shown on those two as a Details button.

// DocumentStatus gains `createRejected?: boolean`; so does statusFor, as a fourth argument,
// default false.

// ui-store.ts: UiState gains
//   /** Words for a screen reader that must outlast the screen they came from. */
//   appAnnouncement: { text: string } | null;
//   announceInApp: (text: string) => void;

// discard.ts
/** Leaves the open document, then discards it, as `leaveAndGo` does. Never rejects. */
export function discardAndGo(options: {
  db: LocalDatabase;
  content: Pick<ContentManager, 'discard'>;
  documentId: Uuid;
  title: string; // already through displayTitle
  goHome: () => Promise<void>;
  announce: (text: string) => void;
}): Promise<void>;
```

- [ ] **Step 1: Write the failing tests.**
  - `DocumentScreen.test.tsx`, by the banners' text:
    - with a record: `["Some of your changes weren't savedDetails"]`; for a viewer, that and then `You can view this document`; in an outdated app, the outdated banner first; on a trashed document, before the Trash banner.
    - a rejected create: only `This document is only on this deviceDetails`, with or without records; title and content stay editable; no Share button.
    - `conflict` with `version: 3`: no banner.
  - `DocumentStatus.test.tsx`: `statusFor({ kind: 'waiting' }, online, true, true)` is `Not syncing · changes saved on this device`, `warning`, both online and offline.
  - `discard.test.ts`, after `leave.test.ts`'s pattern: the order is go home, close the content, discard, announce `Discarded "Plan"`. If going home fails, nothing else happens. If the discard fails, it is logged, nothing is announced, and the document stays. If the create has succeeded meanwhile, the content isn't closed and nothing is announced.
  - `DocumentRoute.test.tsx`:
    - `Details opens the dialog, and Dismiss takes the banner away`: focus ends on `.document-body`; status `Dismissed`.
    - `discarding an open document goes to All documents`: the path is `/`, the document is gone from Dexie, and the app's live region says `Discarded "Mine"`.
    - `a change rejected while the document is open shows its banner`: add a record; the banner appears without a reload.
- [ ] **Step 2:** Run the web test command on `src/editor src/rejected`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `screenRules`, the rejected banner goes after `outdated` and before every other, and changes no editing rule. `DocumentScreen` holds whether the dialog is open, gives it its own `announce` and `bodyRef` for focus, and runs `discardAndGo` with `announceInApp`. `AppAnnouncement` is an `sr-only` element with `aria-live="polite"` and no role, so `getByRole('status')` never finds it. It feeds the store's value to `useAnnouncement`, and `AppShell` always renders it.
- [ ] **Step 4:** Run the web test command on `src`, `pnpm typecheck` and `pnpm lint`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): say in the open document that changes weren't saved`

### Task 7: The whole path in a browser

**Files:** Create `apps/web/e2e/rejected-changes.e2e.ts`. Modify `apps/web/playwright.config.ts` (add it to chromium's `testMatch`).

Follow `manage-collaborators.e2e.ts` for sharing and the role menu, and `trash.e2e.ts` for lists. `ONE_SYNC` is 45 s. The browser's local database is named `coauthor`; tests 2 and 3 write to it with plain IndexedDB in `page.evaluate`.

- [ ] **Step 1: Write the test** `a rename by someone who became a viewer is explained`. Ana creates a document and shares it with Ben as an editor; Ben opens it.
  1. `contextB.setOffline(true)`. Ben renames it to `{title} final` and leaves the field.
  2. Ana sets Ben's role to Viewer and waits until `Waiting to sync` is gone.
  3. `contextB.setOffline(false)`. Within `ONE_SYNC`, Ben sees the heading with the old title and the banner `Some of your changes weren't saved`.
  4. In All documents he clicks `Not saved: "{title}"`. The dialog has `Couldn't rename this document to "{title} final".` and `You no longer have permission to edit it.`
  5. Dismiss: no badge, and still none after a reload, once the list's `aria-busy` is `false`.
- [ ] **Step 2: Write the test** `many long changes fit on a phone`. Ana creates a document and it syncs. Add 40 records for it to `rejectedChanges`, renames to different 200-letter titles without spaces. At 375 × 700, reload and open the badge. The dialog's `scrollWidth` is at most its `clientWidth`; Dismiss and Close are in the viewport (`toBeInViewport({ ratio: 1 })`); Dismiss clears the badge.
- [ ] **Step 3: Write the test** `a rejected create can be discarded`. Ana creates a document and it syncs. Set its row to `syncState: 'conflict'`, `conflictReason: 'invalid'`, `version: 0`, and reload. In the open document: Details, Discard, confirm. The path is `/`, and the document isn't listed.
- [ ] **Step 4:** Run `pnpm test:e2e`. Expected: PASS, existing tests included.
- [ ] **Step 5: Look at it** in the browser, in dark and light, at 1280, 900 and 375 px: the badge in a list, both dialogs, the confirmation, and both banners.
- [ ] **Step 6:** Run `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: PASS.
- [ ] **Step 7:** Commit: `test(web): rejected changes end to end`. Report what was built, the files changed, the tests added, and that there is no migration to push.
