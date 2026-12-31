# Lost-access Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone whose open document goes sees "You no longer have access to this document" with a way back, within a second or two while online.

**Architecture:** The document screen asks for a sync as soon as the server refuses access, so the row goes from the device. The route remembers the document it last had, in memory. Once the row is gone, a new component checks that the same user is still signed in and picks between the lost-access page and today's "isn't on this device" message.

**Tech Stack:** TypeScript, React, Dexie (`useKeyedLiveQuery`), TanStack Router, Vitest, React Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-30-lost-access-page-design.md`

## Global Constraints

- `apps/web` and documents only. No migration, dependency, Dexie version, editor schema, `packages/sync` or server change.
- Exact words:
  - heading `You no longer have access to this document`
  - line `Your access to "{title}" has ended, or the document was deleted forever.`, with the title through `displayTitle`
  - link `Back to documents`, to `/`, class `btn`
  - `This document isn't on this device.` is unchanged
- Only a sync removes a document. The server's refusal alone never clears or hides content.
- No code computes a role; `useOwnRole` stays the only reader of it.
- ply classes from `PLY.md`; custom CSS uses ply's properties, no hard-coded colors. Named exports, one component per file.
- Tests: no fixed waits; before asserting that something is absent, wait for a sign that it could have appeared.
- Only one test run that uses the local Supabase at a time.

## Review Focus

- The grant goes before the document does (two separate live queries): an owner who purges must still not be told they lost access. Task 2.
- Another account signs in while the page is mounted: the new user is never shown what the previous one had open. Task 2 (hook) and Task 3 (page).
- Someone is made a viewer and revoked moments later: the second change syncs at once too. Task 1.
- From a lost document straight to another missing one, and back: neither shows the lost-access page. Task 2 and Task 3.
- A document renamed while open, or without a title: the page shows the latest title, or `Untitled document`. Task 2 and Task 3.

## Files

| File (under `apps/web/src/editor` unless a path is given)  | Responsibility                                            |
| ---------------------------------------------------------- | --------------------------------------------------------- |
| `document-rules.ts`, `DocumentScreen.tsx`                  | Say when access was refused; sync once for it             |
| `use-last-seen.ts` (new)                                   | The document this tab last had here, for this ID and user |
| `BackToDocuments.tsx` (new)                                | The link, shared by three pages                           |
| `LostAccessPage.tsx` (new)                                 | The page's icon and words                                 |
| `MissingDocument.tsx` (new)                                | What shows once the row is gone                           |
| `DocumentFrame.tsx`, `DocumentScreen.css`                  | An action under the frame's message                       |
| `apps/web/src/routes/_signed-in/documents.$documentId.tsx` | Wires them together                                       |

---

### Task 1: Sync at once when the server refuses access

**Files:**

- Modify: `apps/web/src/editor/document-rules.ts` (`DocumentRules`, `documentRules`), `apps/web/src/editor/DocumentScreen.tsx` (the `behind` effect)
- Test: `apps/web/src/editor/document-rules.test.ts`, `apps/web/src/editor/DocumentScreen.test.tsx`

**Interfaces — Produces:** `DocumentRules.behindOnAccess: boolean`: the server refuses the content as `forbidden` or `not_found`, and the document is still on this device.

- [ ] **Step 1: Write the failing rules test**, beside "the role on this device is behind the server":

```ts
test.each<[string, Patch, boolean]>([
  ['connected', {}, false],
  ['forbidden', { content: { connection: refused('forbidden') } }, true],
  ['not found', { content: { connection: refused('not_found') } }, true],
  ['in Trash, which has its own', { content: { connection: refused('trashed') } }, false],
])('access on this device is behind the server: %s', (_name, patch, behind) => {
  expect(rules(patch).behindOnAccess).toBe(behind);
});
```

- [ ] **Step 2: Write the failing screen tests.** They replace `"another refusal doesn't sync"`, which pinned the old behavior:

```ts
test.each(['forbidden', 'not_found'] as const)(
  'a %s refusal syncs once and keeps the banner',
  async (reason) => {
    const document = await putDocument(db);
    await openEditable(document, 'viewer');
    expect(syncNow).not.toHaveBeenCalled();
    setState(document.id, { kind: 'refused', reason });
    setState(document.id, { kind: 'refused', reason });
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(bannerTexts()).toEqual([NO_ACCESS]);
  },
);

test('access refused right after the role was lowered syncs again', async () => {
  const document = await putDocument(db);
  await openEditable(document, 'editor');
  setState(document.id, READ_ONLY);
  expect(syncNow).toHaveBeenCalledTimes(1);
  setState(document.id, { kind: 'refused', reason: 'forbidden' });
  expect(syncNow).toHaveBeenCalledTimes(2);
});
```

- [ ] **Step 3: Run them**

Run: `pnpm --filter @coauthor/web exec vitest run src/editor/document-rules.test.ts src/editor/DocumentScreen.test.tsx`
Expected: the new tests fail; the rest pass.

- [ ] **Step 4: Implement.** Add `behindOnAccess`. In `DocumentScreen`, give it an effect of its own that calls `syncNow`; leave the effect for Trash and the role as it is. One flag for all three would stay `true` from one reason to the next, and hide the second.

- [ ] **Step 5: Run them again.** Expected: PASS.

- [ ] **Step 6: Commit** `feat(web): sync at once when access is refused (5.3a)`

---

### Task 2: Remember the document this tab last had

**Files:**

- Create: `apps/web/src/editor/use-last-seen.ts`
- Test: `apps/web/src/editor/use-last-seen.test.tsx`

**Interfaces — Produces:**

```ts
/** `role`: the last one known; `null` if none ever was. */
export type LastSeen = { title: string; role: Role | null };

/**
 * The document as this tab last had it, or `null` if it hasn't since `documentId` or `userId`
 * last changed. `document` and `role` are what `useDocumentRow` and `useOwnRole` give.
 */
export function useLastSeen(
  documentId: Uuid,
  userId: Uuid,
  document: DocumentRecord | null | undefined,
  role: Role | null | undefined,
): LastSeen | null;
```

Rules: a row that is present and not purged is recorded, trashed or not. A known role is only ever replaced by another known role, never by `null` or `undefined`.

- [ ] **Step 1: Write the failing tests** with `renderHook` and `rerender`, one per line:

| Test                       | Calls in order                                        | Result                               |
| -------------------------- | ----------------------------------------------------- | ------------------------------------ |
| nothing seen yet           | document `undefined`, then `null`                     | `null`                               |
| a purged row is not seen   | row with `purgedAt`                                   | `null`                               |
| kept once the row is gone  | editor's row, then `null`                             | `{ title: 'Notes', role: 'editor' }` |
| a trashed row counts       | row with `deletedAt`, then `null`                     | `{ title: 'Notes', role: 'editor' }` |
| the latest title and role  | owner `Old`, then editor `New`, then `null`           | `{ title: 'New', role: 'editor' }`   |
| the role goes first        | owner's row, same row with role `null`, then `null`   | role `owner`                         |
| the role is known late     | row with role `undefined`, then `viewer`, then `null` | role `viewer`                        |
| another document, and back | A seen, B missing, A missing                          | `null` for B, `null` for A           |
| another user               | seen by one user, then missing for another            | `null`                               |

- [ ] **Step 2: Run them**

Run: `pnpm --filter @coauthor/web exec vitest run src/editor/use-last-seen.test.tsx`
Expected: FAIL, the module doesn't exist.

- [ ] **Step 3: Implement.** Keep it in `useState` and adjust the state during render when what was seen changes, as React documents for state that follows props. Not a ref, which the hooks lint rules don't allow during render, and not an effect, which would be one render late. Set the state only when a value differs.

- [ ] **Step 4: Run them again.** Expected: PASS. Run `pnpm lint` too: no new warnings.

- [ ] **Step 5: Commit** `feat(web): remember the document a tab last had (5.3a)`

---

### Task 3: The page, and what shows for a missing document

**Files:**

- Create: `BackToDocuments.tsx`, `LostAccessPage.tsx`, `MissingDocument.tsx` in `apps/web/src/editor`
- Modify: `apps/web/src/editor/DocumentFrame.tsx`, `apps/web/src/editor/DocumentScreen.css`, `apps/web/src/editor/TrashedPage.tsx` (use `BackToDocuments`), `apps/web/src/routes/_signed-in/documents.$documentId.tsx`
- Test: `apps/web/src/editor/LostAccessPage.test.tsx` (new, through `renderApp`, set up as `TrashedPage.test.tsx`), `apps/web/src/editor/DocumentRoute.test.tsx`, `apps/web/src/editor/document-css.test.ts`

**Interfaces:**

- Consumes: `useLastSeen` and `LastSeen` (Task 2).
- Produces:

```ts
export function BackToDocuments(): JSX.Element;
export function LostAccessPage(props: { title: string }): JSX.Element;
/** What takes a document's place once it isn't on this device. */
export function MissingDocument(props: {
  db: LocalDatabase;
  userId: Uuid;
  lastSeen: LastSeen | null;
}): JSX.Element;
// DocumentFrame gains: action?: ReactNode, shown under the message.
```

- [ ] **Step 1: Write the failing page tests** in `LostAccessPage.test.tsx`. `HEADING`, `NOT_HERE` and `line(title)` hold the exact words from Global Constraints. "Goes" means the document's row and its grants are deleted in one transaction, as a sync does.

| Test                                      | Steps                                                                                        | Expect                                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| replaces an open document and takes focus | an editor's `Theirs` is open, focus in the editor; it goes                                   | the heading, focused; `line('Theirs')`; `Back to documents` with `href` `/`; no editor |
| focus elsewhere is left alone             | focus on the `Starred` link; it goes                                                         | the heading shows; focus still on the link                                             |
| replaces the Trash page                   | the Trash page shows; it goes                                                                | the heading, focused                                                                   |
| the latest title                          | rename the row to `Renamed`, wait for it on screen; it goes                                  | `line('Renamed')`                                                                      |
| no title                                  | title `''`; it goes                                                                          | `line('Untitled document')`                                                            |
| the owner purges                          | own document open; `purgeDocument`                                                           | `NOT_HERE` with `Back to documents`; no heading                                        |
| the grant goes before the row             | own document open; delete the grant, wait until the title field is gone, then delete the row | `NOT_HERE`; no heading                                                                 |
| never seen here                           | open an unknown ID                                                                           | `NOT_HERE` with `Back to documents`                                                    |
| another missing document                  | lose A, navigate to an unknown ID                                                            | `NOT_HERE`; no heading                                                                 |
| access comes back                         | lose it, then put the row and grants back                                                    | the editor `Theirs`; no heading                                                        |
| on a phone                                | `installMatchMedia(false, 375)`; it goes                                                     | the `Open navigation` button                                                           |

- [ ] **Step 2: Write the failing sign-out tests** in the same file. A flash can't be seen by looking afterwards, so watch for it: a `MutationObserver` on `document.body`, started before the clear, records whether `HEADING` or `NOT_HERE` was ever on screen (as "focus is on that message as soon as it shows" does in `DocumentRoute.test.tsx`).
  - `signing out never shows it`: a shared document is open and `supabase.auth.signOut` is held on a promise. Sign out through the account menu. Once `signOut` has been called, wait for the editor to be gone, release the promise, and wait for the sign-in page. Neither text was ever on screen.
  - `another account signing in never shows it`: a shared document is open; `bindUser(db, uuidv7())`; wait for the editor to be gone, then for `signedInUserId` to have been read again (spy on `db.syncMeta.get`). Neither text was ever on screen.

- [ ] **Step 3: Update the tests the change makes wrong** in `DocumentRoute.test.tsx`: `when the document goes, the dialog closes and focus moves to what it says` and `focus is on that message as soon as it shows, never on the page in between` use a shared document, so they now expect the heading `You no longer have access to this document`, focused. In `document-css.test.ts`, add that `.document-frame-action` has `align-self: flex-start`, and on a phone a `margin` with `20px`.

- [ ] **Step 4: Run them**

Run: `pnpm --filter @coauthor/web exec vitest run src/editor/LostAccessPage.test.tsx src/editor/DocumentRoute.test.tsx src/editor/document-css.test.ts`
Expected: the new and updated tests fail; the rest pass.

- [ ] **Step 5: Implement the pieces.**
  - `LostAccessPage`: `FullPageState` with `<Lock size={32} strokeWidth={1.5} aria-hidden />`, as `TrashedPage` does with its icon.
  - `DocumentFrame`: the action in a `div.document-frame-action` under the message, so the button keeps its own width. Give the message the class `document-failure`, which keeps it off the edges on phones, in line with the button.
  - `MissingDocument`: reads whether `signedInUserId(db)` is still `userId`, with `useKeyedLiveQuery`. While loading, or when it isn't: an empty `DocumentFrame`. Otherwise `LostAccessPage` if `lastSeen` isn't `null` and its role isn't `owner`; else the `NOT_HERE` frame with `BackToDocuments`. The read must start here, once the row is known to be gone: signing out clears the rows and the user in one transaction, so a read made after it always sees both. A read made earlier, in the route, could still say "signed in" for one render.

- [ ] **Step 6: Wire the route.** Call `useLastSeen(documentId, userId, document, role)` before any return. Return `MissingDocument` for a `null` or purged row, before waiting for the role: a missing document needs none.

- [ ] **Step 7: Run them again, then everything in the app**

Run: `pnpm --filter @coauthor/web exec vitest run`
Expected: PASS, with no new console errors.

- [ ] **Step 8: Commit** `feat(web): the lost-access page (5.3a)`

---

### Task 4: Browser tests, documents, and the last checks

**Files:**

- Modify: `apps/web/e2e/access-changes.e2e.ts`, `apps/web/e2e/offline.e2e.ts`, `apps/web/e2e/trash.e2e.ts`
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (5.3a row), `docs/superpowers/specs/2026-12-07-design-system-design.md` ("Access lost" row), `docs/superpowers/specs/2026-12-14-access-changes-design.md`, `docs/superpowers/specs/2026-12-16-trash-design.md`

- [ ] **Step 1: Update `access-changes.e2e.ts`.** After Ana removes Ben, replace the banner check. The banner may be gone before a test can see it, so it isn't checked here; Task 1 covers it.

```ts
// Well under the 30 seconds between syncs, so only the refusal can have asked for one.
await expect(
  pageB.getByRole('heading', { name: 'You no longer have access to this document' }),
).toBeVisible({ timeout: 15_000 });
await pageB.getByRole('link', { name: 'Back to documents' }).click();
await expect(pageB.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
```

- [ ] **Step 2: Update the three other places** that wait for `This document isn't on this device.` after Ben's open document goes (`offline.e2e.ts`, two tests; `trash.e2e.ts`, one). They expect the same heading, with their `ONE_SYNC` timeout.

- [ ] **Step 3: Run each changed file 10 times, alongside others**

Run: `pnpm --filter @coauthor/web exec playwright test access-changes offline trash --repeat-each=10`
Expected: all pass. A failure now and then is a possible bug: find its cause, don't rerun until it passes.

- [ ] **Step 4: Check that the browser test can fail.** Take out Task 1's effect for a moment and run `access-changes` until it fails on the 15 seconds (a sync by interval can land inside it by chance), then put it back.

- [ ] **Step 5: Update the documents.** The slice plan's 5.3a row says it is done, what shows when, and links the design. The design system's "Access lost" row gains the line's words. The access changes and Trash designs each get a one-line pointer where they describe what a removed document shows.

- [ ] **Step 6: Run the full checks**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`
Expected: all pass.

- [ ] **Step 7: Commit** `test(web), docs: the lost-access page in the browser, and 5.3a's outcome`. Don't push or open a pull request without the maintainer's go-ahead.
