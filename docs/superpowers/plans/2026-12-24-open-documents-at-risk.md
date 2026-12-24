# Open Documents at Risk Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Signing out never warns because someone else is typing, and always names a document whose edits are neither saved here nor known to be on the server.

**Architecture:** Update rows that came from the server are marked in the write that saves them, and don't count as waiting. The connection times its question to the server by the user's own edits, and checks the device after received ones. The content manager lists open documents with unsaved, unconfirmed edits, and every sign-out step reads that list with the database's.

**Tech Stack:** Yjs, `y-dexie`, Dexie, Hocuspocus provider, React, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-24-open-documents-at-risk-design.md`

## Global Constraints

- Branch: `fix/sign-out-open-documents`. No new dependency, Postgres migration, Dexie version or document schema change. Never touch `production`.
- Only `packages/editor/src/persistence.ts` touches `y-dexie` or its updates table.
- An edit the server lacks is never counted as uploaded. When in doubt, a row counts as waiting.
- Delays: 3000 ms after the user's own last change; a check 5000 ms after a received one. Sign-out's wait stays 10 000 ms.
- No change to what is on screen.
- Tests wait for results, never for a length of time. Every test below is seen to fail before its code is written.
- `pnpm test` needs `pnpm supabase start`.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **Two tabs with the same document open while a colleague types.** Neither tab makes it wait (Task 1).
2. **A viewer whose device is full while a colleague types.** The failed saves are all the colleague's, so nothing is listed (Task 3).
3. **An edit that failed to save, then the connection drops.** It stays listed, and drops off after reconnecting (Task 3).
4. **A commenter's comment that failed to save**, while their content is read-only: the document is listed (Task 3).
5. **An unsaved edit reaching the server during the wait.** Signing out goes ahead without asking (Task 4).

---

### Task 1: Marking what came from the server

**Files:**

- Modify: `packages/editor/src/persistence.ts`
- Test: `packages/editor/src/persistence.test.ts`

**Interfaces (produced):**

```ts
export function attachPersistence(
  db: ContentDatabase,
  doc: Y.Doc,
  key: string,
  /** Whether an update with this origin came from the server, which therefore has it. */
  options?: { isFromServer?: (origin: unknown) => boolean },
): PersistenceHandle;
/** Moves `key`'s record past received rows; resolves whether anything is still waiting. */
export function settleReceived(db: ContentDatabase, key: string): Promise<boolean>;
```

- [ ] **Step 1: Write the failing tests** in `describe('upload records')`. A helper `receive(key, doc, edit)` makes `edit` in another `Y.Doc` holding the same content and applies the resulting update to `doc` with the origin `SERVER`; `open` passes `isFromServer: (origin) => origin === SERVER`.
  - `a change received from the server is not waiting`: after `receive`, `waitingContent(db)` is `[]`.
  - `the user's own edit is waiting among received ones`: receive, own, receive: `waitingContent(db)` is `[{ documentId: id, kind: 'content', last: <the own row's number> }]`.
  - `marking passes received rows and stops at an own edit the server lacks`: rows received, own A, received, own B; `markUploaded` with a snapshot taken after A and before the second received row: `through` is the second received row's number, and the key is still waiting.
  - `settling passes received rows only`: received, received: `settleReceived` resolves `false` and `through` is the last row. Then own, received: it resolves `true` and `through` hasn't moved.
  - `settling a cleared document writes nothing`: resolves `false`, `contentUploads` is empty.
  - `merged rows count as waiting`: receive three times, `compressYDocs(db)`: `waitingContent` lists the key; `markUploaded` with everything clears it.
  - `merged rows already passed don't wait`: receive three times, `settleReceived`, `compressYDocs(db)`: `[]`.
  - `a received change that completes an own edit doesn't hide it`: apply an own update B to `doc` without its predecessor A, saved by hand as a row (as after A failed to save), then receive A: the key is waiting, with `last` = B's row.
  - `another tab with the document open doesn't make a received change wait`: a second `TestDatabase` attached to the same key; receive the same update in both; `[]` in each.
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/editor exec vitest run src/persistence.test.ts`. Expected: the new ones fail.
- [ ] **Step 3: Implement.**
  - A second origin symbol, `RECEIVED`: `toStored` uses it when `isFromServer(origin)`; `toCaller` ignores it as it does `BRIDGE`.
  - A module-level `WeakSet<Uint8Array>` of received updates, filled by an `updateV2` listener on the stored doc. It is added **before** `DexieYProvider.load`, because `y-dexie`'s own listener saves synchronously; `detach` removes it.
  - A `creating` hook on the updates table, added once per database (a `WeakSet` of databases), sets `received: 1` on a row whose `u` is in that set.
  - `UpdateRow` gains `received?: 1`. `waitingContent` keeps its cheap check on the highest number first, then reads the rows above `through`; `last` is the highest unmarked one. `markUploaded` and `settleReceived` share one function that moves `through` past rows that are marked or, given a snapshot, contained in it.
- [ ] **Step 4: Run them again.** Expected: the whole file passes. Then `pnpm --filter @coauthor/sync exec vitest run`: passes unchanged.
- [ ] **Step 5: Commit** `feat(editor): changes received from the server don't count as waiting`.

### Task 2: When the server is asked

**Files:**

- Modify: `apps/web/src/content/content-connection.ts`, `apps/web/src/content/content-manager.ts`, `apps/web/src/editor/content-session.ts`
- Test: `apps/web/src/content/content-connection.live.test.ts`, `apps/web/src/content/content-manager.live.test.ts`

**Interfaces:**

- Consumes: `attachPersistence`'s `isFromServer`, `settleReceived`.
- Produces, in `content-connection.ts`:

```ts
/** Whether a doc's update came from the server: a provider applied it. */
export function isFromServer(origin: unknown): boolean; // instanceof HocuspocusProvider
export const DEFAULT_ASK_DELAYS = { again: [0, 300, 600, 1200, 2400, 5000], afterChange: 3000, afterReceived: 5000 };
// createContentConnection's options gain:
/** Whether saved changes still wait for the server; asked a while after a received change. */
stillWaiting?: () => Promise<boolean>;
```

- [ ] **Step 1: Write the failing tests.** `typeSteadily(lease)` inserts a character every 20 ms until stopped (the colleague's typing, not a wait for a result).
  - Manager: `while a colleague types without pausing, a viewer's document never waits`: with `afterReceived: 50`, watch `waitingContent` from the first received character until 40 have arrived; it is `[]` every time.
  - Manager: `an own edit stops waiting while a colleague keeps typing`: two editors; the edit is listed, then `waitingContent` becomes `[]` while the colleague is still typing.
  - Manager: `rows merged while a colleague types stop waiting without a pause`: `compressYDocs(db)` mid-typing (through a test-only import from `y-dexie` if `apps/web` can resolve it; otherwise strip the marks from the rows with `db.table('$contents.doc_updates')`); waiting, then `[]`, still typing.
  - Connection: `received changes alone ask the server nothing`: `stillWaiting` resolves `false`; after it has been called twice, `onServerHas` has been called only for the connect.
  - Connection: `a received change asks when something still waits`: `stillWaiting` resolves `true`; `onServerHas` is called again.
  - Connection: `a failing check is logged`, and the document still syncs.
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web exec vitest run src/content`. Expected: the new ones fail.
- [ ] **Step 3: Implement.**
  - The doc's `update` listener reads the origin. Own changes restart the 3-second timer as today. A received change starts the check timer if none is running, and never touches the other.
  - When the check timer fires: if the own-change timer is running, do nothing, since it will ask. Otherwise await `stillWaiting()`; if true and this connection is still the live one, ask by the same path as after an own change, which first waits for edits on their way.
  - `resetAsking` clears both timers. `pause` or `close` during the check stops it asking.
  - The manager passes `stillWaiting: () => settleReceived(db, contentKey(documentId, kind))`. `openContentSession` passes `isFromServer`.
- [ ] **Step 4: Run them again.** Expected: all of `src/content` and `src/editor` pass, the existing `changes received from others stop waiting too` included.
- [ ] **Step 5: Commit** `fix(web): someone else's typing no longer puts off or triggers asking the server`.

### Task 3: Open documents with unsaved edits

**Files:**

- Modify: `apps/web/src/content/content-connection.ts`, `apps/web/src/content/content-manager.ts`, `apps/web/src/test/fake-content.ts`
- Test: `apps/web/src/content/content-manager.live.test.ts`

**Interfaces (produced):**

```ts
// ContentConnection
/** Whether the server has said it has everything now in the doc. */
serverHasAll(): boolean;
// ContentManager
/** Open documents with edits that failed to save here and that the server isn't known to have. */
unsavedDocuments(): Uuid[];
/** Called when `unsavedDocuments` may have changed. Returns the unsubscribe. */
onUnsavedChange(listener: () => void): () => void;
```

`fake-content.ts` gets both, with `setUnsaved(ids: Uuid[])` that also calls the listeners.

- [ ] **Step 1: Write the failing tests.** Saves fail through `vi.spyOn(db.table('$contents.doc_updates'), 'add').mockRejectedValue(new DOMException('full', 'QuotaExceededError'))`.
  - `an edit that failed to save is listed until the server has it`: listed offline, still listed once `pause` and `resume` have run without a server, then `[]` once the server is back, and `onUnsavedChange` was called for that.
  - `it stays listed on a read-only connection`: a viewer's local edit.
  - `a comment that failed to save counts`: a commenter whose content is read-only.
  - `a received change that failed to save isn't listed`: a viewer; `lease.session.saveFailed` is `true` and `unsavedDocuments()` is `[]`.
  - `a document whose saves work is never listed`, with an edit made offline.
- [ ] **Step 2: Run them.** Expected: they fail.
- [ ] **Step 3: Implement.** `serverHasAll` starts `false`; each answer sets it to `answer.hasAllOf(doc)`, and an update that isn't from the server sets it to `false`. Nothing else changes it, a dropped connection included. When an answer turns it `true`, the connection's listeners are called. The manager calls its own listeners from each channel's connection listener and from `session.onSaveFailed`.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the content manager lists open documents with unsaved edits`.

### Task 4: Sign-out counts them

**Files:**

- Modify: `packages/sync/src/at-risk.ts`, `packages/sync/src/session.ts`, `apps/web/src/auth/session.ts`, `apps/web/src/auth/wait-for-uploads.ts`, `apps/web/src/auth/use-sign-out.ts`
- Test: `packages/sync/src/at-risk.test.ts`, `packages/sync/src/session.test.ts`, `apps/web/src/auth/wait-for-uploads.test.ts`, `apps/web/src/auth/session.test.ts`, `apps/web/src/shell/AccountMenu.test.tsx`

**Interfaces:**

- Consumes: `unsavedDocuments`, `onUnsavedChange`, `fake-content`'s `setUnsaved`.
- Produces:

```ts
export function documentsAtRisk(
  db: LocalDatabase,
  unsaved?: readonly Uuid[],
): Promise<DocumentAtRisk[]>;
export function watchDocumentsAtRisk(
  db,
  onChange,
  onError,
  unsaved?: () => readonly Uuid[],
): () => void;
export type ClearOptions = {
  discard?: readonly Uuid[];
  /** Open documents with edits this device failed to save; read inside the transaction. */
  unsaved?: () => readonly Uuid[];
};
// waitForUploads' options gain:
content: Pick<ContentManager, 'unsavedDocuments' | 'onUnsavedChange'>;
```

- [ ] **Step 1: Write the failing tests.**
  - `at-risk`: an unsaved document is listed with its title; one that also has a waiting rename is listed once; one with no row isn't listed.
  - `session` (sync): `clearLocalData` throws `UnsyncedChangesError` naming an unsaved document missing from `discard`, and clears nothing; with it in `discard`, it clears.
  - `wait-for-uploads`: an unsaved document is waited for, and the wait ends with `[]` when `setUnsaved([])` runs; it is still listed at the limit; offline, it is returned at once.
  - `session` (web): a document that becomes unsaved after the first check makes `signOut` throw, and content resumes.
  - `AccountMenu`: with an unsaved document, offline, the dialog lists its title under "may not have uploaded".
- [ ] **Step 2: Run them.** Expected: they fail.
- [ ] **Step 3: Implement.** In `documentsAtRisk`, unsaved IDs join `waiting`, so the existing rule for a missing row applies. `waitForUploads` re-reads the list on `onUnsavedChange` and handles it exactly as a database change. `signOut` passes `unsaved: () => content.unsavedDocuments()`.
- [ ] **Step 4: Run them again.** `pnpm --filter @coauthor/sync exec vitest run` and `pnpm --filter @coauthor/web exec vitest run src/auth src/shell src/share-link`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(web): signing out names documents with edits that failed to save`.

### Task 5: End to end, and the documents

**Files:**

- Modify: `apps/web/e2e/sign-out.e2e.ts`, `CLAUDE.md`, `docs/superpowers/specs/2026-12-24-sign-out-unsynced-design.md`, `docs/superpowers/specs/2026-12-23-background-upload-design.md`

- [ ] **Step 1: Write the browser test** `signing out while someone else types asks nothing`: Ana shares a document with Ben as an editor and both open it. Ben types without pausing until the test ends. Once Ana sees his words, she signs out. Sign-in shows within 20 s, and the recorded dialogs are `[]`. Move the dialog recorder into a function both tests in this file use.
- [ ] **Step 2: Check that it catches the bug.** Run it with `apps/web/src` and `packages` as they are on `main`, in a throwaway way that leaves the branch untouched. Expected: FAIL, with the dialog recorded.
- [ ] **Step 3: Run it on the branch**, with `background-upload.e2e.ts`: `pnpm --filter @coauthor/web exec playwright test sign-out.e2e.ts background-upload.e2e.ts --repeat-each=10`. Expected: all pass.
- [ ] **Step 4: Update the documents.** 5.4's "Known limits" says both are fixed, links the new design and keeps only its two remaining limits. 5.8's design: received changes don't count as waiting, and the two delays. `CLAUDE.md`: `attachPersistence(db, doc, key, { isFromServer })` and `settleReceived(db, key)` in the interface list.
- [ ] **Step 5: Run everything.** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`, then `comments-typing.e2e.ts`. Expected: PASS.
- [ ] **Step 6: Commit** `test(web): signing out while someone else types; docs: open documents at risk`.

Then a review of the whole branch, its fixes, and one pull request to `main`.
