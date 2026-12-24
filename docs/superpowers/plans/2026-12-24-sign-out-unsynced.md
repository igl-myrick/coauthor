# Sign-out With Unsynced Changes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Signing out waits briefly for uploads, then names the documents that would lose work and asks, and it never clears another account's data.

**Architecture:** `packages/sync` lists the documents at risk and checks that list again inside the clearing transaction. `apps/web` waits for the list to empty (up to 10 seconds), then `useSignOut` asks through one dialog that both sign-out buttons share.

**Tech Stack:** Dexie, React, TanStack Router, Zustand, Vitest, React Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-24-sign-out-unsynced-design.md`

## Global Constraints

- Branch: `feat/sign-out-unsynced`. No new dependency, Postgres migration, Dexie version or document schema change. Never touch `production`.
- `apps/web` doesn't depend on `dexie`: live queries outside React come from `packages/sync`.
- Content is read and cleared only through `@coauthor/editor/persistence`.
- Never compute a role in TypeScript.
- The wait lasts at most 10 000 ms. Each named part of the dialog shows at most 5 titles.
- Copy is exact, as given in Task 4. Glossary words only (`GLOSSARY.md`). Class names from `PLY.md` or the component's own CSS file, with ply's custom properties.
- Tests wait for results, never for a length of time. Timers are faked where a limit is tested.
- `pnpm test` needs `pnpm supabase start`.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **A document created offline and closed, then online and signing out.** Its text uploads during the wait instead of being listed (Task 3).
2. **Escape in the dialog on a phone.** It closes only the dialog, not the navigation drawer behind it (Task 4).
3. **Pressing Sign out twice.** One wait and one dialog (Task 4).
4. **Another tab signs out while this dialog is open.** Confirming still lands on sign-in, with no error (Task 2).
5. **Very long or blank titles.** Long ones wrap, and blank ones read "Untitled document" (Task 4).

---

### Task 1: The documents at risk

**Files:**

- Create: `packages/sync/src/at-risk.ts`, `packages/sync/src/at-risk.test.ts`
- Modify: `packages/sync/src/rejected.ts` (export `documentIdOf` within the package), `packages/sync/src/index.ts`, `packages/sync/src/index.test.ts`

**Interfaces:**

- Consumes: `waitingContent`, `contentTables` from `@coauthor/editor/persistence`; `isRejectedCreate`; `documentIdOf(entry: OutboxEntry): Uuid`.
- Produces, exported from `@coauthor/sync`:

```ts
export type DocumentAtRisk = {
  documentId: Uuid;
  /** `null` once the document was left or deleted forever: its row is gone. */
  title: string | null;
  /** The server isn't known to have it, so clearing the device loses all of it. */
  onlyHere: boolean;
  /** The server rejected its create, so waiting can't help. */
  rejected: boolean;
};
export function documentsAtRisk(db: LocalDatabase): Promise<DocumentAtRisk[]>;
/** Calls `onChange` with the list now and after every change. Returns the unsubscribe. */
export function watchDocumentsAtRisk(
  db: LocalDatabase,
  onChange: (documents: DocumentAtRisk[]) => void,
  onError: (error: unknown) => void,
): () => void;
```

- [ ] **Step 1: Write the failing tests** in `at-risk.test.ts`, with the fixtures of `testing.ts` and `writeContent` as in `session.test.ts`:

| Test                                    | Setup                                                                  | `documentsAtRisk(db)`                                              |
| --------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------ |
| nothing waiting                         | synced document, content marked uploaded                               | `[]`                                                               |
| a rename waits                          | `seedDocument`, `renameDocument(…, 'New')`                             | `[{ documentId, title: 'New', onlyHere: false, rejected: false }]` |
| a share waits                           | `shareDocument`                                                        | that document                                                      |
| only an open waits                      | `recordOpened`                                                         | `[]`                                                               |
| content waits                           | `writeContent(id)`                                                     | that document                                                      |
| comments wait                           | `writeContent(id + ':comments')`                                       | that document                                                      |
| a new document                          | `createDocument`                                                       | `onlyHere: true, rejected: false`                                  |
| a rejected create, no content           | `seedDocument({ version: 0, changeSeq: null, syncState: 'conflict' })` | `onlyHere: true, rejected: true`                                   |
| at risk three ways                      | rename, content and comments on one document                           | one entry                                                          |
| left                                    | `leaveDocument` on a synced document                                   | `title: null, onlyHere: false`                                     |
| deleted forever                         | `purgeDocument` on a synced document                                   | `title: null, onlyHere: false`                                     |
| created and deleted forever, never sent | `createDocument`, `purgeDocument`                                      | `[]`                                                               |
| the same, but the create was sent       | set its `document.create` entry's `attempts` to 1                      | `title: null`                                                      |
| content without a row                   | `writeContent(uuidv7())`                                               | `[]`                                                               |
| a dismissible rejected change           | `seedRejectedChange`                                                   | `[]`                                                               |

And for `watchDocumentsAtRisk`: it reports `[]`, then the document after a rename, then `[]` after `db.outbox.clear()`; it also reports a change made only by a `contentUploads` write; after the unsubscribe it reports nothing more.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/sync exec vitest run src/at-risk.test.ts`. Expected: FAIL, `./at-risk` not found.
- [ ] **Step 3: Implement `at-risk.ts`.** One read transaction over `documents`, `outbox` and `contentTables(db)`, which must also join a surrounding transaction. `onlyHere` is `version === 0 && changeSeq === null` on the row. `watchDocumentsAtRisk` wraps Dexie's `liveQuery`, as `worker.ts` does.
- [ ] **Step 4: Export** both functions and the type. Add the function names to `FUNCTIONS` in `index.test.ts`, and `documentIdOf` to `INTERNAL`.
- [ ] **Step 5: Run** `pnpm --filter @coauthor/sync test`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(sync): list the documents a sign-out would lose changes to`.

---

### Task 2: Clearing only what was confirmed, and only this account's

**Files:**

- Modify: `packages/sync/src/session.ts`, `packages/sync/src/errors.ts`, `packages/sync/src/index.ts`, `apps/web/src/auth/session.ts`, `apps/web/src/auth/use-sign-out.ts`, `apps/web/src/auth/sign-in-problem.ts`
- Test: `packages/sync/src/session.test.ts`, `packages/sync/src/index.test.ts`, `apps/web/src/auth/session.test.ts`, `apps/web/src/auth/SignInPage.test.tsx`

**Interfaces:**

- Consumes: `documentsAtRisk`, `DocumentAtRisk` (Task 1).
- Produces:

```ts
// @coauthor/sync
export type ClearOptions = { /** Shown to the user and confirmed. */ discard?: readonly Uuid[] };
export function clearLocalData(
  db: LocalDatabase,
  userId: Uuid,
  options?: ClearOptions,
): Promise<void>;
export function bindUser(db: LocalDatabase, userId: Uuid): Promise<BindResult>;
export class UnsyncedChangesError extends Error {
  readonly documents: readonly DocumentAtRisk[];
} // replaces `count`
export class UserChangedError extends Error {} // now exported
// apps/web/src/auth/session.ts
export function signOut(
  supabase: SupabaseClient,
  db: LocalDatabase,
  content: Pick<ContentManager, 'pause' | 'resume' | 'closeAll'>,
  userId: Uuid,
  discard?: readonly Uuid[],
): Promise<void>;
```

- [ ] **Step 1: Write the failing tests** in `packages/sync/src/session.test.ts`. Existing calls gain `userId`; `discardUnsynced: true` becomes `discard` with the created IDs; the two `bindUser` discard tests go.
  - "refuses a document missing from `discard`": two drafts, `discard: [first]` rejects with `UnsyncedChangesError` whose `documents` hold both IDs, and nothing is cleared.
  - "refuses for waiting content alone": `writeContent` on a synced document rejects.
  - "clears a rejected create only when it is in `discard`".
  - "a new edit to a confirmed document doesn't refuse": confirm, rename it again, then clear succeeds.
  - "another account's data survives": device bound to B, `clearLocalData(db, A)` rejects with `UserChangedError`, B's document and `signedInUserId` remain. The same with B's document at risk: still `UserChangedError`.
  - "a device with no user clears": resolves.
  - `bindUser`: refuses to switch for waiting content alone, and changes nothing.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/sync test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Inside the one transaction, check the account first, then the documents. Move `UserChangedError` from `INTERNAL` to `FUNCTIONS` in `index.test.ts`, and drop "Internal" from its comment.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Write the failing tests** in `apps/web/src/auth/session.test.ts`:
  - `signOut` with `discard: [id]` clears, and calls are `['pause', 'closeAll']`.
  - "another account's session isn't ended": device bound to B, `signOut(…, A)` rejects with `UserChangedError`; `supabase.auth.signOut` not called; calls are `['pause', 'resume:B']`.
  - "another tab already signed out": no user bound, `signOut(…, A, [id])` resolves with calls `['pause', 'closeAll']`.
  - The undone sign-in still reports `{ kind: 'unsynced-changes', count: 1 }`, where `count` is now documents.

  In `SignInPage.test.tsx`, the message for `count: 2` becomes, exactly:
  `The other account wasn't signed in: 2 documents from the account already on this device may have changes that haven't uploaded. Sign out of that account first.`
  Add `count: 1`: `… 1 document from the account already on this device may have changes that haven't uploaded. …`

- [ ] **Step 6: Implement.** On `UserChangedError`, `signOut` resumes content for `signedInUserId(db)`. `use-sign-out.ts` passes `error.documents.length` to its present message for now; Task 4 replaces it.
- [ ] **Step 7: Run** `pnpm typecheck && pnpm --filter @coauthor/web exec vitest run src/auth src/shell src/share-link src/App.test.tsx`. Expected: PASS.
- [ ] **Step 8: Commit** `feat(sync, web): sign-out clears only this account, and only confirmed documents`.

---

### Task 3: Waiting for uploads

**Files:**

- Create: `apps/web/src/auth/wait-for-uploads.ts`, `apps/web/src/auth/wait-for-uploads.test.ts`
- Modify: `apps/web/src/router.ts`, `apps/web/src/main.tsx`, `apps/web/src/test/render-app.tsx`, `apps/web/src/test/render-with-context.tsx`

**Interfaces:**

- Consumes: `documentsAtRisk`, `watchDocumentsAtRisk`, `DocumentAtRisk` (Task 1); `SessionStatusStore`.
- Produces:

```ts
export const UPLOAD_WAIT_MS = 10_000;
/** What is still at risk once waiting can't help any more; `[]` when everything is in. */
export function waitForUploads(options: {
  db: LocalDatabase;
  syncNow: () => void;
  uploadNow: () => void;
  sessionStatus: SessionStatusStore;
  /** Called once, only if there is something to wait for. */
  onWaiting: () => void;
  /** Aborting rejects with the signal's reason. */
  signal: AbortSignal;
}): Promise<DocumentAtRisk[]>;
```

`RouterContext` gains `uploadNow: () => void` ("Asks for a look for changes to upload in closed documents now"). `renderApp` and `renderWithContext` provide and return a `vi.fn()` for it.

- [ ] **Step 1: Write the failing tests:**
  - Nothing at risk: resolves `[]`; `onWaiting`, `syncNow` and `uploadNow` not called.
  - Offline (`navigator.onLine` false), or `hasSession` `false` or `null`: resolves the list at once; `onWaiting` not called.
  - Only rejected creates: resolves the list at once.
  - A rename waits, then the outbox empties: `onWaiting`, `syncNow` and `uploadNow` once each, then resolves `[]`.
  - A new closed document's create syncs during the wait (delete its outbox entry, set `version: 1, changeSeq: 5`, leaving its content waiting): `uploadNow` is called a second time.
  - Nothing uploads: with only `setTimeout`/`clearTimeout` faked, resolves the list after 10 000 ms and not at 9 999.
  - Mid-wait, each of these resolves the current list: the `offline` event, `hasSession` turning `false`, all but a rejected create uploading.
  - Aborted mid-wait: rejects, and later changes call nothing.
  - The database closes mid-wait: rejects.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web exec vitest run src/auth/wait-for-uploads.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Call `uploadNow` again whenever a document that was `onlyHere` in the previous list no longer is. Every way of ending removes the watcher, listeners and timer. In `main.tsx`, `uploadNow` is `() => { backgroundUpload?.uploadNow(); }`.
- [ ] **Step 4: Run** the same command, then `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): wait for uploads before a sign-out`.

---

### Task 4: Asking

**Files:**

- Create: `apps/web/src/auth/SignOutDialog.tsx`, `SignOutDialog.css`, `SignOutDialog.test.tsx` (same folder)
- Modify: `apps/web/src/auth/use-sign-out.ts`, `apps/web/src/shell/AccountMenu.tsx`, `AccountMenu.css`, `apps/web/src/share-link/OpenSharedDocument.tsx`
- Test: also `apps/web/src/shell/AccountMenu.test.tsx`, `apps/web/src/share-link/SharePage.test.tsx`, `apps/web/src/App.test.tsx`

**Interfaces:**

- Consumes: `signOut` (Task 2), `waitForUploads` (Task 3), `ConfirmDialog`, `displayTitle`.
- Produces:

```ts
export function SignOutDialog(props: {
  documents: readonly DocumentAtRisk[]; // never empty
  onConfirm: () => void;
  onCancel: () => void;
}): ReactNode;
export function useSignOut(userId: Uuid): {
  signOut: () => Promise<void>;
  /** From the press until it ends, the dialog included. */
  pending: boolean;
  /** Waiting for uploads: show "Signing out…". */
  waiting: boolean;
  message: string | null;
  /** Set while asking. */
  asking: { documents: readonly DocumentAtRisk[]; confirm: () => void; cancel: () => void } | null;
};
```

**Exact copy** (one / several):

| Part | Shown for                   | Text                                                                                                                                                                                                                           |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | `onlyHere`                  | `This document is only on this device. Signing out deletes it for good:` / `These documents are only on this device. Signing out deletes them for good:`                                                                       |
| 2    | has a title, not `onlyHere` | `Changes to this document may not have uploaded. Signing out loses those changes:` / `Changes to these documents may not have uploaded. Signing out loses those changes:`                                                      |
| 3    | `title` is `null`           | `You left or deleted 1 document forever, but that hasn't synced yet. If you sign out now, it may come back.` / `You left or deleted 2 documents forever, but that hasn't synced yet. If you sign out now, they may come back.` |

Title: `Sign out?` (changed by the maintainer during the build, 2026-12-24). Confirm: `Sign out anyway`, tone `danger`. After five titles: `and 3 more`. While waiting: `Signing out…`.

- [ ] **Step 1: Write the failing dialog tests:** each part alone and all three together, with title and exact text; singular and plural; titles sorted with `localeCompare`; six documents show five titles and `and 1 more`, separately per part; a blank title reads `Untitled document`; the dialog's description includes the lists; Cancel has focus.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web exec vitest run src/auth/SignOutDialog.test.tsx`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `SignOutDialog`** on `ConfirmDialog`. Each list is a `<ul>` labelled by its part's sentence; titles use `overflow-wrap: anywhere`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Write the failing flow tests.** `AccountMenu.test.tsx`, replacing "a refused sign-out says how many changes wait":
  - Offline with a draft: the dialog names it. Cancel: dialog gone, focus on the account button, path `/`, document kept, `supabase.auth.signOut` not called.
  - The same, then `Sign out anyway`: path `/sign-in`, device empty.
  - Online with a session and a rename waiting: `role="status"` reads `Signing out…` and the menu item is disabled; clearing the outbox then lands on `/sign-in`, and no dialog appeared.
  - Nothing at risk: `Signing out…` never shows.
  - A second document is created while the dialog is open: confirming keeps the device and shows the dialog with both.
  - The device's user changes while the dialog is open: confirming shows the new user's app, no message, `supabase.auth.signOut` not called.
  - Signing out starts, then the menu unmounts during the wait (phone width, close the drawer): once the outbox clears, the user is still signed in.
  - Phone width: Escape in the dialog closes it, and the drawer is still open.
  - Two presses give one `syncNow` call and one dialog.

  `SharePage.test.tsx`: the refusal test becomes: the dialog names `Renamed`; Cancel stays on `/share` with both buttons enabled; confirming goes to `/sign-in` and keeps the link.

  `App.test.tsx`: the stopped sign-out test cancels the dialog instead. Its text and lease checks stay; `content.calls` is now `[]`, since nothing pauses before a confirmation.

- [ ] **Step 6: Run** `pnpm --filter @coauthor/web exec vitest run src/auth src/shell src/share-link src/App.test.tsx`. Expected: the new tests FAIL.
- [ ] **Step 7: Implement the hook and both screens.** `signOut` waits, then clears with no `discard`, or asks. `confirm` clears with the IDs shown. `UnsyncedChangesError` asks again with `error.documents`; `UserChangedError` only runs `router.invalidate()`; anything else sets `Couldn't sign out. Try again.` Unmounting aborts the wait. In `AccountMenu`, an Escape `keydown` inside the dialog must not reach the drawer's handler, and must not be prevented, or the dialog won't close. The status line uses the alert's place and style, without the error color.
- [ ] **Step 8: Run** the same command, then `pnpm typecheck && pnpm lint`. Expected: PASS.
- [ ] **Step 9: Look at it** in the running app: both themes, desktop, collapsed rail and phone width, with all three parts showing.
- [ ] **Step 10: Commit** `feat(web): sign-out names the documents it would lose, and asks`.

---

### Task 5: Browser tests and documents

**Files:**

- Create: `apps/web/e2e/sign-out.e2e.ts`
- Modify: `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` (§5), `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (5.4), `docs/superpowers/specs/2026-12-07-design-system-design.md` (5.4's row)

**Interfaces:** Consumes the helpers in `apps/web/e2e/app.ts` (`signIn`, `createDocument`, `editorOf`, `offlineSwitch`).

- [ ] **Step 1: Write the tests,** each with a random title and its own context:
  - "offline, sign-out names the document and asks": create, type, wait for `Saved`, go offline, type `Written offline`, sign out. The `alertdialog` `Sign out?` lists the title. Cancel, check it closed, and the editor still has the text. Sign out again and confirm: the sign-in page shows.
  - "a document made offline is listed as only on this device": from an open, saved document, go offline, create a second one, sign out. The dialog is `Sign out?` and lists the second title.
  - "online, sign-out waits for the last words": type `Last words` and sign out at once. The sign-in page shows with no dialog. Sign in again, open the document from the list, and it contains `Last words`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web exec playwright test sign-out.e2e.ts --repeat-each=10`. Expected: PASS every time in Chromium, Firefox and WebKit. A single failure is investigated, not rerun.
- [ ] **Step 3: Run the browser tests that sign out or upload:** `pnpm --filter @coauthor/web exec playwright test account-menu.e2e.ts share-links.e2e.ts background-upload.e2e.ts sign-out.e2e.ts`. Expected: PASS.
- [ ] **Step 4: Update the documents.** Spec §5: the rule names documents, counts content, comments and rejected creates, and links the design. Slice plan 5.4: "**Done** (date)", with links to the design and this plan. Design system: the dialog's row links the design.
- [ ] **Step 5: Run** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: PASS.
- [ ] **Step 6: Commit** `test(web): signing out with unsynced changes, end to end; docs: 5.4`.

Report as `CLAUDE.md` asks. There is no migration to push. Pushing and opening the pull request wait for the maintainer.
