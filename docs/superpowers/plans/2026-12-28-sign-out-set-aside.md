# Sign-out and Edits Set Aside Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Signing out never clears set-aside edits the person wasn't told about, and says when edits can't be saved because of Trash or couldn't be kept at all.

**Architecture:** `documentsAtRisk` in `packages/sync` says more about each document, and the clear compares what is at risk with what the question showed, not only with document IDs. The sign-out hook carries both through. The dialog, the "Moved to trash" page and the "Not saved" dialog show it.

**Tech Stack:** TypeScript, Dexie, React, Vitest, React Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-28-sign-out-set-aside-design.md`

## Global Constraints

- No migration, dependency, document schema or Dexie version change.
- Use the words of `GLOSSARY.md`: "role", never "permission"; "document", never "file". ply classes from `PLY.md` only.
- Every wording is the design's, exactly.
- Tables are read whole and filtered in memory, so the number of database requests doesn't grow with the documents (`at-risk.ts`).
- Tests: no fixed waits; before asserting that something is absent, wait for a sign that it could have appeared.
- Only one test run that uses the local Supabase at a time.

## Review Focus

- A document at risk in several ways (unsent changes, a copy, a new notice): it is in each matching part, and confirming once is enough. Task 1, Task 2.
- A notice from before Sign out was pressed: never asks. Task 1.
- Sign out, Cancel, then Sign out again: a notice shown the first time doesn't ask again. Task 2.
- A document trashed or restored while the question is open: confirming doesn't ask again just for that. Task 1.
- The "Moved to trash" page while the read of set-aside edits is still running: no line flashes in or out. Task 3.

---

### Task 1: What is at risk, and what was agreed to

**Files:**

- Modify: `packages/sync/src/at-risk.ts`, `packages/sync/src/session.ts`, `packages/sync/src/refused-edits.ts`, `packages/sync/src/index.ts`
- Modify, only to keep types and calls correct: users of `DocumentAtRisk` and `discard` in `apps/web/src/auth`
- Test: `packages/sync/src/at-risk.test.ts`, `packages/sync/src/session.test.ts`

**Interfaces — Produces:**

```ts
export type DocumentAtRisk = {
  // as today, and:
  /** In Trash, so a copy set aside can't be saved until it is restored. */
  trashed: boolean;
  /** Edits were refused since `knownNotices` was read, and nothing could be kept of them. */
  refused: boolean;
};
export type AtRiskOptions = {
  unsaved?: readonly Uuid[];
  /** The notices without a copy that existed before. Without it, notices never count. */
  knownNotices?: readonly Uuid[];
};
export function documentsAtRisk(
  db: LocalDatabase,
  options?: AtRiskOptions,
): Promise<DocumentAtRisk[]>;
/** IDs of the refused edits of which no copy was kept. */
export function noticesWithoutCopy(db: LocalDatabase): Promise<Uuid[]>;
/** What the user was shown about a document, and agreed to lose. */
export type Agreed = Pick<DocumentAtRisk, 'documentId' | 'setAside' | 'refused'>;
export type ClearOptions = {
  agreed?: readonly Agreed[]; // replaces `discard`
  unsaved?: () => readonly Uuid[];
  knownNotices?: readonly Uuid[];
};
```

`watchDocumentsAtRisk` takes the same options, with `unsaved` as a function, as today. A document that is only `refused` has `unsent: false` and `setAside: false`.

The clear throws `UnsyncedChangesError`, clearing nothing, when a document at risk isn't in `agreed`, has `setAside` but wasn't agreed with it, or has `refused` but wasn't agreed with it. `bindUser` passes no `knownNotices`.

- [ ] **Step 1: Write the failing tests**
  - `documentsAtRisk`: a document in Trash with a copy has `trashed: true`; a live one `false`. A notice without a copy counts only with `knownNotices` given and its ID missing from it, as `refused: true`. A document with unsent changes, a copy and a new notice is listed once with all three.
  - `clearLocalData`: agreed `{ setAside: false }`, then a copy is added: rejects with `UnsyncedChangesError`, `refusedEdits` still has the row. Agreed `{ setAside: true }`: clears. A new content edit in an agreed document: clears. A new notice: rejects; the same with `knownNotices` holding it: clears; agreed `{ refused: true }`: clears. Trashed after agreeing: clears.
  - `bindUser` with only a notice switches.
  - The existing request-count test for `documentsAtRisk` still passes.
- [ ] **Step 2: Run `pnpm --filter @coauthor/sync test` and see the new tests fail**
- [ ] **Step 3: Implement, and change the callers' `discard` to `agreed`**
- [ ] **Step 4: Run `pnpm --filter @coauthor/sync test` and `pnpm typecheck`: both pass**
- [ ] **Step 5: Commit** `fix(sync): clearing the device compares what the user was shown`

### Task 2: The sign-out question

**Files:**

- Modify: `apps/web/src/auth/use-sign-out.ts`, `wait-for-uploads.ts`, `session.ts`, `SignOutDialog.tsx`
- Test: `apps/web/src/auth/wait-for-uploads.test.ts`, `session.test.ts`, `SignOutDialog.test.tsx`, and the file that tests the hook through the account menu

**Interfaces — Consumes:** everything Task 1 produces.

The hook reads `noticesWithoutCopy` when Sign out is pressed, before anything else, and uses that list for the wait and every clear until the sign-out ends. Confirming passes the documents that were shown as `agreed`. Waiting can't help a document that is only `refused`.

- [ ] **Step 1: Write the failing tests**
  - Dialog, one and several of each: `You have unsaved changes set aside from this document. It's in Trash, so you can only save them if it's restored. Signing out loses them:` / `… from these documents. They're in Trash, so you can only save them if they're restored. Signing out loses them:`; `Your changes to this document couldn't be saved, because your role was changed:` / `… to these documents …`.
  - All six parts at once, in the design's order, each title only in its own list. A document in Trash with a copy is only in the Trash part, not in the ordinary set-aside one.
  - Only the refused part: the button is `Sign out`, without `data-tone="danger"`. With any other part: `Sign out anyway`, danger.
  - Hook: a copy set aside while the question is open, then confirm: the question shows again with it, and the device isn't cleared; confirming again signs out. A notice without a copy that appears during the wait: the question shows. One from before: signs out without asking. After Cancel, a second Sign out doesn't ask about the notice it already showed.
- [ ] **Step 2: Run `pnpm --filter @coauthor/web exec vitest run src/auth src/shell` and see them fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run the same command: passes**
- [ ] **Step 5: Commit** `fix(web): sign-out asks again about edits set aside or refused meanwhile`

### Task 3: Documents in Trash

**Files:**

- Modify: `apps/web/src/editor/TrashedPage.tsx`, `apps/web/src/editor/FullPageState.tsx` only if a second line needs it, `apps/web/src/rejected/SetAsideItem.tsx`, `apps/web/src/rejected/NotSavedDialog.tsx`
- Test: `apps/web/src/editor/TrashedPage.test.tsx`, `apps/web/src/rejected/NotSavedDialog.test.tsx`

**Interfaces — Consumes:** `useRefusedEdits(db, documentId)`. **Produces:** `SetAsideItem` prop `trashed: boolean`.

- [ ] **Step 1: Write the failing tests**
  - Page: with a copy, `You have unsaved changes to it on this device. If it's restored, you can save them as a new document.`; with only a notice, or nothing, no such line. The page waits for both reads before it shows its heading.
  - Dialog on a trashed document: Save has `aria-disabled="true"` and is described by `You can't save this while the document is in Trash`; pressing it asks the server nothing; Discard still works. This reason comes before the offline and signed-out ones. Restored, Save works again.
- [ ] **Step 2: Run `pnpm --filter @coauthor/web exec vitest run src/editor/TrashedPage.test.tsx src/rejected` and see them fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run the same command: passes**
- [ ] **Step 5: Commit** `fix(web): say why edits set aside can't be saved from Trash`

### Task 4: In the browser, and the documents

**Files:**

- Modify: `apps/web/e2e/refused-edits.e2e.ts`, `docs/superpowers/specs/2026-12-24-sign-out-unsynced-design.md`, `docs/superpowers/specs/2026-12-24-refused-edits-design.md`, `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`

- [ ] **Step 1: Write the browser test** `edits set aside from a document in Trash are kept until it is restored`, with `withBenOffline`: Ben is made viewer and goes online, `expectReset`; Ana moves the document to Trash from the list; Ben's page shows the new line; he presses Sign out in the account menu, sees the Trash part naming the document, and cancels; Ana restores it; Ben saves the edits as a new document, which has his line.
- [ ] **Step 2: See it fail** with Task 3's page line taken out for the run, then pass with it: `pnpm --filter @coauthor/web exec playwright test refused-edits --project=chromium`
- [ ] **Step 3: Run it 10 times alongside others**: `playwright test refused-edits sign-out --project=chromium --repeat-each=10`
- [ ] **Step 4: Update the designs and the slice plan.** Where the sign-out design describes `discard`, that a notice never counts, and "up to four parts", point to the new design in a few words. In the refused edits design, §3, the same for signing out and Trash. Mark 5.4a done in the slice plan and take it out of the "can go at any time" line.
- [ ] **Step 5: Run every check**: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, and `playwright test sign-out refused-edits trash rejected-changes`
- [ ] **Step 6: Commit** `test(web), docs: edits set aside from a document in Trash`
