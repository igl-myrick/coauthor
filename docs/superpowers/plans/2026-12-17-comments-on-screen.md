# Comments on screen (4.10c) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put comments on screen: the Comment button, highlights, the margin, side panel and phone sheet, resolved, detached and waiting threads, "Unknown user" and `?comment=`, and settle the five notes the 4.10c row carries, plus 4.10a's caret note.

**Architecture:** A new `CommentHighlights` extension in `packages/editor` draws decorations from `threadPlacements(state)`, for the threads the app says to show. Everything else is in a new `apps/web/src/comments/` folder: hooks that read the comments `Y.Doc` (`useSyncExternalStore`) and the placements, pure functions that order threads and lay out margin cards, and the components. `DocumentScreen` wires them in and decides who may write with `mayWriteComments`. Drafts and the panel's state are ephemeral UI state, in the Zustand UI store; the selected thread is in the URL.

**Tech Stack:** React, Tiptap/ProseMirror decorations, Yjs, Zustand, TanStack Router (typed search), Dexie (`useLiveQuery`), ply, Lucide. Vitest + React Testing Library, Playwright (Chromium and Firefox; WebKit too for the comment flows).

**Spec:** `docs/superpowers/specs/2026-12-16-comments-design.md` (sections "4.10c: comments on screen", "Where a highlight is", "Outdated apps and content errors"), the 4.10c row of `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`, `docs/adr/0006-recording-where-text-moves.md`.

## Global Constraints

- No new dependency, migration, or content schema change; if one turns out to be needed, stop and ask (comments design, Constraints). Task 2 re-types letters in the content doc as part of an editor's own edit (Q1); that is not a schema change.
- Comment data is read and written only through `@coauthor/editor/comments`. It is never copied into Dexie, Zustand or TanStack Query; drafts (unposted text) are UI state and may live in Zustand.
- A comment write never changes the content `Y.Doc`, its undo history or the content schema.
- A lost highlight is acceptable; a highlight on the wrong text is not. Nothing guesses where text went.
- After a `contentError`: no highlights drawn, no thread can be started; threads still list, oldest first, none called detached; replying, editing, deleting and resolving work.
- Who may write comments: `mayWriteComments` in `apps/web/src/content/comment-access.ts`, and nothing else. Resolve and reopen: `mayResolveThread`. Edit and delete: `mayChangeComment`.
- Copy, exactly: "Comment", "Cancel", "Reply…", "Resolve", "Reopen", "Edit", "Delete", "Edited", "Comment deleted", "Unknown user", "Comments", "Open", "Resolved", "Text no longer in the document", "Waiting for this text to sync".
- Comment button: Lucide `MessageSquarePlus`, last in the toolbar's link group. Shortcut Ctrl/Cmd+Alt+M, matched on `event.code === 'KeyM'` (Option+M types "µ" on a Mac).
- The margin shows when the page area is at least 1,016 px wide (`MARGIN_MIN_WIDTH = 1016`), measured on the page area, not the window.
- Styling: ply only, classes from `PLY.md`, colors only from theme variables (`apps/web/src/theme/theme.css`), touch targets at least 44 × 44 px, focus outlines kept.
- Glossary terms: thread, comment, reply, resolve, detached thread, commenter, viewer, editor, owner.
- Tests: Vitest + RTL for components, Vitest for pure functions and the extension, Playwright for the user flows (Chromium and Firefox, and WebKit for `comments.e2e.ts`). Each layout is tested at phone width too (design system §4.5).
- Done: `pnpm typecheck && pnpm lint && pnpm test` pass, and `pnpm test:e2e` for the flows touched.

## Review Focus

1. **Typing over a commented phrase** with text that shares its first or last letter ("brave new" → "bold"): no letter stays highlighted (note 1). Task 2.
2. **Remote edits while a draft is open:** someone deletes the selected text while the composer is open; posting still works and the thread is detached. Task 7.
3. **Thread selected by URL that isn't there yet** (`?comment=` for a thread still syncing): kept until the comments connection has synced, then dropped. Task 10.
4. **Someone else's new comment** never moves focus or scrolls the page, in every layout. Task 8 and Task 10.
5. **Role changes while open** (a commenter made a viewer, the server answering read-only): controls disappear without losing a typed draft from the store until the document is left. Task 10.

---

## File structure

`packages/editor/src/`

- `text-move-codec.ts` — Task 1 (negative days).
- `document-letters.ts`, `text-recording.ts` — Task 1 (loops); `text-recording.ts` — Task 2 (letters typed over).
- `comment-highlights.ts` (new) — the decorations, `setCommentHighlights`, `threadsAt`. Task 3.
- `editor-extensions.ts`, `comments.ts` — register and export it. Task 3.
- `read-only-selection.ts` — Task 12 (caret side).

`apps/web/src/comments/` (new)

- `use-threads.ts`, `use-placements.ts`, `use-comment-people.ts` — reading. Task 4.
- `arrange-threads.ts`, `comment-rights.ts` — pure rules. Task 4.
- `start-comment.ts` — selection to a draft thread. Task 7.
- `CommentComposer.tsx`, `CommentItem.tsx`, `CommentThread.tsx`, `CommentThread.css` — one thread. Tasks 5–6.
- `layout-cards.ts`, `use-margin-room.ts`, `CommentsMargin.tsx`, `CommentsMargin.css` — Task 8.
- `CommentsPanel.tsx`, `CommentsPanel.css`, `CommentsButton.tsx` — Task 9.
- `CommentsArea.tsx`, `use-selected-thread.ts` — Task 10.

Elsewhere in `apps/web/src/`

- `ui-store.ts` — comment UI state. Task 5.
- `editor/Toolbar.tsx` — Comment button, commenter mode. Task 7.
- `editor/ToolbarPopover.tsx` — the Tab rule. Task 11.
- `editor/ContentEditor.tsx`, `editor/ContentEditor.css`, `theme/theme.css` — highlights and their colors. Task 3.
- `editor/DocumentScreen.tsx`, `editor/DocumentScreen.css`, `routes/_signed-in/documents.$documentId.tsx` — wiring and `?comment=`. Task 10.
- `e2e/comments.e2e.ts`, `e2e/comments-typing.e2e.ts`, `e2e/read-only-focus.e2e.ts` — Tasks 12–13.

---

### Task 1: Two small text move fixes (notes 4 and 5)

**Files:**

- Modify: `packages/editor/src/text-move-codec.ts` (`encodeChunk`)
- Modify: `packages/editor/src/document-letters.ts:67`, `packages/editor/src/text-recording.ts:313`
- Test: `packages/editor/src/text-move-codec.test.ts`, `packages/editor/src/text-moves.test.ts` (or the existing test beside each function)

**Interfaces:** none new.

- [ ] **Step 1: Write the failing tests**

```ts
test('a day before 1970 is written as day 0', () => {
  const chunk = decodeChunk(encodeChunk([[1, 0, 2, 0, 3]], dayOf(Date.UTC(1969, 11, 1))));
  expect(chunk).toEqual({ day: 0, moves: [[1, 0, 2, 0, 3]] });
});

test('reading letters keeps 200,000 unchanged blocks after an edit', () => {
  // A doc of 200,000 one-letter paragraphs; edit the first; readLetters(next, fragment, previous)
  expect(() => readLetters(next, fragment, previous)).not.toThrow();
  expect(readLetters(next, fragment, previous).blocks).toHaveLength(200_000);
});

test('a merge of more than 125,000 moves is recorded', () => {
  // Two people start typing in the same empty line; the second's text has 150,000 runs
  // (alternate formatting so each letter is its own item). Assert the recorded moves cover all.
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --filter @coauthor/editor test -- text-move-codec document-letters text-recording`
Expected: the day test fails (decode returns null); the two others throw `RangeError: Maximum call stack size exceeded`.

- [ ] **Step 3: Fix**

`encodeChunk` writes `Math.max(0, day)`. Replace both `push(...list)` with a `for…of` loop and the same comment `text-moves.ts:65` has. Grep `packages/editor/src` for `push(...` and fix any other unbounded one found.

- [ ] **Step 4: Run the tests again**

Run: same as Step 2. Expected: PASS.

- [ ] **Step 5: Commit** — `fix(editor): record moves dated before 1970, and very long lists without spreading`

---

### Task 2: Typing over a commented phrase (note 1)

**Decided (maintainer, 2026-12-17, Q1):** re-type the kept letters. It is separate from 5.9 (reviewing offline edits that overlap), but it must merge safely with edits made at the same time, offline ones included.

**Cause:** ProseMirror's step deletes the whole selection, but the binding diffs text and keeps letters the new text shares at either end (in "Hello brave new world" → "Hello bold world" it keeps the "b"). The thread's anchor still names that "b", so it stays highlighted.

**Approach:** after a local edit, `TextRecording` finds letters that the edit's steps deleted (in ProseMirror's view) but that are still in the `Y.Doc`, and replaces each run of them in the `Y.Doc` with a fresh copy of the same characters and formatting, in a transaction with the binding's origin, so it joins the same undo step. Each new copy is inserted **just before** its old letter, and only then is the old letter deleted. In the other order, Yjs puts the new copy after the deleted one, where it competes with text others typed after it at the same time, and a merge can scramble the order. The old letters being deleted, a thread about only them is detached and undo brings them back as recorded copies. No record is written for them: they are typing, not moves. The ProseMirror document doesn't change.

**Files:**

- Modify: `packages/editor/src/text-recording.ts`
- Test: `apps/web/src/editor/text-recording.test.ts` (beside the recording tests, which use real editors), `apps/web/src/editor/comment-tracking.test.ts`

**Interfaces:**

- Produces: nothing exported. Inside `text-recording.ts`: `keptButDeleted(before: DocumentLetters, transaction: Transaction, content: Y.Doc): LetterRun[]` and `retype(content: Y.Doc, runs: readonly LetterRun[]): void`.

- [ ] **Step 1: Write the failing tests** (in `comment-tracking.test.ts`, using its existing two-device helpers)

```ts
test.each([
  ['brave new', 'bold'], // shares the first letter
  ['brave new', 'snow'], // shares the last
  ['brave new', 'brew'], // both
])('typing %j over a thread with %j detaches it', (phrase, typed) => {
  // comment on `phrase` in "Hello brave new world"; select it; type `typed`
  expect(placementOf(thread)).toEqual({ status: 'detached' }); // on both devices
});

test('undo after typing over brings the whole highlight back', () => {
  // as above with 'bold', then undo
  expect(highlightedText(thread)).toBe('brave new'); // on both devices
});

test('typing over part of a phrase keeps the rest highlighted', () => {
  // thread on "brave new"; select "brave"; type "bold"
  expect(highlightedText(thread)).toBe('new');
});
```

And in `text-recording.test.ts`:

```ts
test('re-typed letters keep their formatting and the documents still match', () => {
  // "Hello **brave** new"; select "brave"; type "bold" with bold on
  expect(editor.getJSON()).toEqual(yDocToJSON(content));
  expect(boldRunsOf(content)).toEqual(['bold']);
});

test('typing over is one undo step', () => {
  // type over, undo once
  expect(textOf(editor)).toBe('Hello brave new world');
});

test('typing over records no move for the re-typed letters', () => {
  /* readMoves(content) is empty */
});

test.each(['A first', 'B first'])(
  'typing over while another device types beside the kept letter converges (%s)',
  (order) => {
    // "Hello brave new world" on two devices, apart. A selects "brave new" and types "bold";
    // B types "Y" just before "b" and "X" just after it. Sync in `order`.
    expect(textOf(a)).toBe(textOf(b));
    // The re-typed "b" keeps its place: B's "Y" stays before it, and "old" stays whole.
    expect(textOf(a)).toMatch(/^Hello Yb/);
    expect(textOf(a)).toContain('old');
  },
);
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --filter web test -- comment-tracking text-recording`
Expected: the `test.each` cases fail with `{ status: 'placed', … }` on "b", "w" or both.

- [ ] **Step 3: Implement `keptButDeleted` and `retype`**

`keptButDeleted`: for each `ReplaceStep` in the transaction, the text letters (from `before`, which the extension already keeps) whose old position `StepMap.mapResult(pos).deleted` is true; keep those whose item is still not deleted in `content` after the binding's update. `retype`: for each run, in `content.transact(…, ySyncPluginKey)`, find its `Y.Text` and index, read the attributes there (`toDelta`), `insert` the same string with those attributes at that index (so the old letter is its right neighbour), then `delete` the old letters. Never delete first. Run it where the extension already handles the binding's local update, before the record of moves is written, and only when a run was found. If the binding's mapping (`binding.mapping`) needs refreshing after the change, or the undo step splits, **stop and report**: that is the risk Q1 named.

- [ ] **Step 4: Run the tests again** — same command, Expected: PASS, and the existing `comment-tracking` random-run test still passes.

- [ ] **Step 5: Commit** — `fix(editor): typing over a commented phrase no longer leaves a letter highlighted`

---

### Task 3: Highlights as decorations

**Files:**

- Create: `packages/editor/src/comment-highlights.ts`, `packages/editor/src/comment-highlights.test.ts`
- Modify: `packages/editor/src/editor-extensions.ts` (add `CommentHighlights` beside `CommentTracking`), `packages/editor/src/comments.ts` (export it)
- Modify: `apps/web/src/editor/ContentEditor.css`, `apps/web/src/theme/theme.css`, and the color table of `docs/superpowers/specs/2026-12-07-design-system-design.md` (Q4)
- Test: `apps/web/src/editor/content-css.test.ts` (or a new `comment-css.test.ts` beside it)

**Interfaces:**

- Consumes: `threadPlacements(state)`, `Range`, `Placement` (4.10b).
- Produces (from `@coauthor/editor/comments`):
  - `type HighlightView = { shown: ReadonlySet<string>; selected: string | null; preview: Range | null }`
  - `setCommentHighlights(view: EditorView, next: HighlightView): void` — dispatches a meta-only transaction; a no-op when nothing changed.
  - `threadsAt(state: EditorState, pos: number): string[]` — IDs of shown, placed threads whose range holds `pos` (`from <= pos < to`), shortest first, then by `from`.
  - `CommentHighlights` extension. Inline decorations with class `comment-highlight`, plus `comment-highlight-selected` for `selected`, attribute `data-thread-id`; `preview` gets `comment-highlight comment-highlight-preview`. Empty `shown` (the default) draws nothing.

- [ ] **Step 1: Write the failing tests** (`comment-highlights.test.ts`, with the editor package's test fixtures)

```ts
test('draws a highlight for each shown, placed thread', () => {
  // two threads placed, shown = {a}
  expect(highlightTexts(view)).toEqual([{ id: 'a', text: 'brave', selected: false }]);
});
test('the selected thread is marked', () => {
  /* selected: 'a' → selected: true */
});
test('a preview range is drawn without a thread', () => {});
test('detached and waiting threads draw nothing', () => {});
test('decorations follow typing before them without a rebuild', () => {
  // type at 0; the decoration set is mapped (same thread ranges, shifted by 1)
});
test('threadsAt gives the shortest first', () => {
  // "brave" inside "brave new": threadsAt(state, posOf('r')) → ['short', 'long']
});
test('nothing is drawn by default', () => {});
```

In `apps/web`, a CSS test: `.comment-highlight` uses `var(--co-comment-highlight)` for its background and has an underline (`text-decoration-line: underline` with `var(--co-comment-underline)`), `.comment-highlight-selected` uses `var(--co-comment-highlight-selected)`; no hard-coded colors; in both themes, body text on each background meets 4.5:1 and the underline meets 3:1 against the page (use `test/css-contrast`).

- [ ] **Step 2: Run them to see them fail** — `pnpm --filter @coauthor/editor test -- comment-highlights` and `pnpm --filter web test -- comment-css`. Expected: module not found / no such rule.

- [ ] **Step 3: Implement**

A `Plugin<{ view: HighlightView; set: DecorationSet }>`. In `apply`: on `docChanged`, `set.map(tr.mapping, tr.doc)` (the tracker maps its placements the same way); rebuild when this plugin's meta is set, or when a transaction that changes no document gives `threadPlacements` a different map (the tracker placing threads). That keeps a keystroke from rebuilding 200 highlights (note 2). Theme variables: one value per theme in `theme.css`, chosen to pass the contrast test and to differ from every `--co-highlight-*` preset.

- [ ] **Step 4: Run the tests again** — Expected: PASS.

- [ ] **Step 5: Commit** — `feat(editor): draw comment highlights`

---

### Task 4: Reading comments in the app

**Files:**

- Create in `apps/web/src/comments/`: `use-threads.ts`, `use-placements.ts`, `use-comment-people.ts`, `arrange-threads.ts`, `comment-rights.ts`, and a `.test.ts(x)` for each
- Modify: none

**Interfaces:**

- Consumes: `readThreads`, `threadsMap`, `threadPlacements`, `mayResolveThread`, `mayChangeComment`, `Thread`, `Comment`, `Placement`; `mayWriteComments`; `personFor`; `AvatarPerson`.
- Produces:
  - `useThreads(comments: Y.Doc | null): readonly Thread[]` — `useSyncExternalStore` over `threadsMap(comments).observeDeep`; the same array while nothing changes; `[]` for `null`.
  - `usePlacements(editor: Editor | null): ReadonlyMap<string, Placement>` — follows the editor's `transaction` event; the map from `threadPlacements`.
  - `useCommentPeople(db: LocalDatabase, ids: readonly string[]): ReadonlyMap<string, AvatarPerson | null>` — `useLiveQuery` on `db.profiles.bulkGet(ids)` through `personFor`; `null` means "Unknown user". By profile, not by grant, so former collaborators keep their names.
  - `type ArrangedThreads = { open: Thread[]; detached: Thread[]; waiting: Thread[]; resolved: Thread[] }`
  - `arrangeThreads({ threads, placements, contentError }: { threads: readonly Thread[]; placements: ReadonlyMap<string, Placement>; contentError: boolean }): ArrangedThreads`
  - `type CommentRights = { write: boolean; isEditor: boolean; mayResolve: (thread: Thread) => boolean; mayChange: (comment: Comment) => boolean }`
  - `commentRights({ role, trashed, userId, comments }: { role: Role | null; trashed: boolean; userId: Uuid; comments: { status: 'loading' | 'loaded' | 'failed'; connection: ConnectionState } }): CommentRights`

- [ ] **Step 1: Write the failing tests**

`arrange-threads.test.ts`:

```ts
test('open threads in document order, then detached, then waiting', () => {
  // placements: b at 10, a at 2, c detached, d waiting
  expect(ids(arranged.open)).toEqual(['a', 'b']);
  expect(ids(arranged.detached)).toEqual(['c']);
  expect(ids(arranged.waiting)).toEqual(['d']);
});
test('threads at the same place keep the oldest first', () => {});
test('resolved threads only in resolved, most recently resolved first', () => {});
test('a thread not yet placed counts as waiting, never detached', () => {});
test('after a contentError every open thread is listed oldest first, none detached', () => {
  expect(ids(arrangeThreads({ threads, placements, contentError: true }).open)).toEqual([
    'old',
    'mid',
    'new',
  ]);
});
```

`comment-rights.test.ts`:

```ts
test.each([
  ['viewer', false],
  ['commenter', true],
  ['editor', true],
  ['owner', true],
])('a %s may write: %s', (role, write) => {});
test('nobody writes in a trashed document', () => {});
test('nobody writes before the comments load, or when they failed', () => {});
test('a read-only answer from the server about comments means no writing', () => {});
test('only writers resolve: the author, an editor or the owner', () => {
  // commenter resolves own thread but not someone else's; viewer resolves nothing
});
test('only their own comments, and only while they may write', () => {});
```

`use-threads.test.tsx`, `use-comment-people.test.tsx` (with `fake-indexeddb`): a reply from another doc re-renders; a tombstoned or missing profile gives `null`; a revoked collaborator's profile still gives their name.

- [ ] **Step 2: Run them to see them fail** — `pnpm --filter web test -- comments/`. Expected: modules not found.

- [ ] **Step 3: Implement.** `commentRights.write` is `mayWriteComments({ role, trashed, loaded: comments.status === 'loaded', connection: comments.connection })`; `mayResolve` and `mayChange` are false unless `write`, then `mayResolveThread(thread, { id: userId, isEditor })` and `mayChangeComment(comment, userId)`, with `isEditor` for `editor` and `owner`.

- [ ] **Step 4: Run the tests again** — Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): read comment threads, placements and authors`

---

### Task 5: The composer and one comment

**Files:**

- Modify: `apps/web/src/ui-store.ts` (+ its test)
- Create: `apps/web/src/comments/CommentComposer.tsx`, `CommentItem.tsx`, `CommentThread.css`, tests

**Interfaces:**

- Consumes: `Avatar`, `Menu`, `ConfirmDialog`, `editComment`, `deleteComment`, `MAX_BODY`, `CommentRights`.
- Produces:
  - In `UiState`: `comments: CommentUi`, `setComments: (change: Partial<CommentUi>) => void`, `setDraft: (key: string, body: string | null) => void`, `resetComments: () => void`, where
    `type CommentUi = { panelOpen: boolean; panelView: 'open' | 'resolved'; composer: { anchor: Anchor; quote: string; quoteLength: number } | null; drafts: Readonly<Record<string, string>> }`.
    Draft keys: `'new'` for the composer, `reply:{threadId}`, `edit:{commentId}`.
  - `CommentComposer({ label, draftKey, submitLabel, onSubmit, onCancel, autoFocus }: { label: string; draftKey: string; submitLabel: string; onSubmit: (body: string) => boolean; onCancel: () => void; autoFocus?: boolean })` — a `<form>` with a labelled `<textarea maxLength={MAX_BODY}>`, Submit and Cancel. Its text is the store's draft. Ctrl/Cmd+Enter submits, Escape cancels. Submit is disabled while the text is blank. On `onSubmit` returning true the draft is cleared.
  - `CommentItem({ comment, person, rights, threadId, comments, announce }: {...})` — avatar, name or "Unknown user", time (`short-date.ts`), "Edited", the body with line breaks kept (`white-space: pre-wrap`), or "Comment deleted". A "⋯" `Menu` with Edit and Delete when `rights.mayChange(comment)`; Delete asks with `ConfirmDialog` first.

- [ ] **Step 1: Write the failing tests**

```ts
test('posts with Ctrl+Enter and with the button, and clears the draft', () => {});
test('Escape cancels; a blank text cannot be posted', () => {});
test('the draft survives unmounting until resetComments', () => {});
test('shows the author, the time and Edited', () => {});
test('shows Unknown user without a profile', () => {});
test('keeps line breaks', () => {});
test('a deleted comment shows Comment deleted, with no menu', () => {});
test('only the author sees Edit and Delete', () => {});
test('Delete asks first, and deletes on confirm', () => {
  // comment.deleted becomes true in the Y.Doc
});
test('Edit replaces the body with a composer and saves', () => {});
```

- [ ] **Step 2: Run them to see them fail.** `pnpm --filter web test -- CommentComposer CommentItem ui-store`

- [ ] **Step 3: Implement.** ply's form classes from `PLY.md`; no new colors.

- [ ] **Step 4: Run the tests again** — Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): comment composer and comment`

---

### Task 6: A thread

**Files:**

- Create: `apps/web/src/comments/CommentThread.tsx`, `CommentThread.test.tsx`

**Interfaces:**

- Consumes: Task 4 and Task 5; `addReply`, `resolveThread`, `reopenThread`; `uuidv7` from `@coauthor/shared`.
- Produces: `CommentThread({ thread, people, rights, comments, userId, selected, onSelect, onLeave, announce, kind }: { thread: Thread; people: ReadonlyMap<string, AvatarPerson | null>; rights: CommentRights; comments: Y.Doc; userId: Uuid; selected: boolean; onSelect: () => void; onLeave: () => void; announce: (text: string) => void; kind: 'placed' | 'detached' | 'waiting' | 'resolved' })`. An `<article tabIndex={-1}>` labelled "{author} on “{quote}”"; detached and waiting threads also show the quote. Comments not deleted, and deleted ones while others remain. A reply composer (draft `reply:{id}`, label "Reply…") and Resolve or Reopen per `rights`. Escape inside calls `onLeave` (back to the text). A click or focus inside calls `onSelect`.

- [ ] **Step 1: Write the failing tests**

```ts
test('is an article named by its author and quote', () => {});
test('a viewer sees the thread without a single control', () => {});
test('replying adds a comment, reopens a resolved thread, and announces it', () => {});
test('Resolve resolves and announces; Reopen reopens', () => {});
test('a commenter can resolve their own thread but not another', () => {});
test('a detached thread shows its quote and can still be replied to and resolved', () => {});
test('Escape calls onLeave', () => {});
```

- [ ] **Step 2: Run to fail** — `pnpm --filter web test -- CommentThread`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit** — `feat(web): comment thread`

---

### Task 7: Starting a thread, and the toolbar for commenters

**Files:**

- Create: `apps/web/src/comments/start-comment.ts`, `start-comment.test.ts`
- Modify: `apps/web/src/editor/Toolbar.tsx`, `Toolbar.css`, `Toolbar.test.tsx`, `apps/web/src/editor/toolbar-state.ts`

**Interfaces:**

- Consumes: `textRange`, `quoteOf`, `anchorFor`, `createThread`, `threadsAt`; `CommentUi['composer']`.
- Produces:
  - `draftFromSelection(state: EditorState): { anchor: Anchor; quote: string; quoteLength: number } | null` — null when the selection holds no text or `anchorFor` can't name it.
  - `postThread(comments: Y.Doc, draft: NonNullable<CommentUi['composer']>, body: string, authorId: Uuid): string | null` — the new thread's ID (`uuidv7()`), or null. Uses the anchor captured when the composer opened, so text deleted meanwhile makes it detached and the comment is kept.
  - `Toolbar` gains `comment: { onComment: () => void; disabled: boolean } | null` and `commentOnly: boolean`. `'comment'` joins `CONTROLS` after `'link'`. With `commentOnly`, the toolbar renders only the Comment button, still a `role="toolbar"`, and is shown on phones too (not only while editing).

- [ ] **Step 1: Write the failing tests**

```ts
// start-comment.test.ts
test('a selection across two paragraphs gives a quote with a line break', () => {});
test('a caret, or a selection of only an image or a rule, gives no draft', () => {});
test('posting after the text was deleted makes a detached thread', () => {
  // draft, delete the text on another device, postThread → placement detached; body kept
});

// Toolbar.test.tsx
test('Comment ends the link group, with its shortcut in its name', () => {
  // accessible name "Comment", aria-keyshortcuts "Control+Alt+M Meta+Alt+M"
});
test('Comment is disabled without a selection of text', () => {});
test('a commenter sees a toolbar with only Comment', () => {});
test('arrow keys still rove over every control, Comment included', () => {});
```

- [ ] **Step 2: Run to fail** — `pnpm --filter web test -- start-comment Toolbar`
- [ ] **Step 3: Implement.** The Comment button's disabled state comes from `toolbar-state.ts` (`draftFromSelection(state) === null || contentError`), so it follows the selection like the other controls.
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit** — `feat(web): start a comment thread from the toolbar`

---

### Task 8: The margin

**Files:**

- Create: `apps/web/src/comments/layout-cards.ts`, `layout-cards.test.ts`, `use-margin-room.ts`, `use-margin-room.test.tsx`, `CommentsMargin.tsx`, `CommentsMargin.css`, `CommentsMargin.test.tsx`

**Interfaces:**

- Produces:
  - `MARGIN_MIN_WIDTH = 1016`.
  - `layoutCards(cards: readonly { id: string; top: number; height: number }[], selected: string | null, gap: number): Map<string, number>` — each card's top. Cards keep document order. Without a selection each goes at its own `top` or just below the one before. With one, it stays at its `top`; those after it are pushed down, those before it up, each no nearer than `gap`; none above 0, where any are pushed down again.
  - `useMarginRoom(pageArea: RefObject<HTMLElement | null>): boolean` — `ResizeObserver` on the page area, true at `MARGIN_MIN_WIDTH` or more.
  - `CommentsMargin({ editor, arranged, composer, ... })` — a `<aside aria-label="Comments">` (complementary). Cards for open threads at `coordsAtPos(from)` relative to the page, laid out by `layoutCards`; the composer as a card at its preview range. Detached and waiting threads in a list under it, with their headings.

- [ ] **Step 1: Write the failing tests**

```ts
test('cards that fit stay level with their text', () => {
  expect(
    layoutCards(
      [
        { id: 'a', top: 0, height: 50 },
        { id: 'b', top: 100, height: 50 },
      ],
      null,
      8,
    ),
  ).toEqual(
    new Map([
      ['a', 0],
      ['b', 100],
    ]),
  );
});
test('a card that would overlap moves down', () => {
  expect(
    layoutCards(
      [
        { id: 'a', top: 0, height: 80 },
        { id: 'b', top: 40, height: 50 },
      ],
      null,
      8,
    ).get('b'),
  ).toBe(88);
});
test('the selected card stays level; the one before moves up', () => {
  expect(
    layoutCards(
      [
        { id: 'a', top: 100, height: 80 },
        { id: 'b', top: 140, height: 50 },
      ],
      'b',
      8,
    ),
  ).toEqual(
    new Map([
      ['a', 52],
      ['b', 140],
    ]),
  );
});
test('nothing goes above the top', () => {});
test('the margin room follows the page area, not the window', () => {});
test('someone else’s new thread never moves focus or scrolls', () => {
  // focus in a reply; add a thread from another doc; activeElement unchanged, no scrollIntoView call
});
```

- [ ] **Step 2: Run to fail** — `pnpm --filter web test -- layout-cards use-margin-room CommentsMargin`
- [ ] **Step 3: Implement.** Measure card heights after render (`useLayoutEffect`), and lay out again on resize and when placements change. The page moves left only while there is an open thread or a composer (a class on `.document-page`).
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit** — `feat(web): comments margin`

---

### Task 9: The side panel, the phone sheet and the header button

**Files:**

- Create: `apps/web/src/comments/CommentsPanel.tsx`, `CommentsPanel.css`, `CommentsPanel.test.tsx`, `CommentsButton.tsx`, `CommentsButton.test.tsx`

**Interfaces:**

- Produces:
  - `CommentsButton({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void })` — Lucide `MessageSquare`, name "Comments, {count} open", `aria-expanded`, the count shown beside the icon when not 0.
  - `CommentsPanel({ variant, arranged, ..., onClose }: { variant: 'panel' | 'sheet'; ... })` — the same complementary region, "Comments", with two views, Open and Resolved (a two-button group with `aria-pressed`, from the store's `panelView`), a close button, and the open view's detached and waiting sections. `panel` sits at the right of the page area; `sheet` is a bottom sheet, as `Menu`'s sheet, with Escape and the backdrop closing it and focus going back to the Comments button.

- [ ] **Step 1: Write the failing tests**

```ts
test('the button shows the number of open threads', () => {});
test('Open lists threads in document order, detached then waiting last', () => {});
test('Resolved is the only place resolved threads show', () => {});
test('a sheet at phone width; Escape closes it and focus returns to the button', () => {});
test('Tab never reaches what is behind the sheet', () => {
  // tab from the last control in the sheet: sheet closes (Task 11's rule) unless a draft is in it
});
```

- [ ] **Step 2: Run to fail** — `pnpm --filter web test -- CommentsPanel CommentsButton`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit** — `feat(web): comments panel, sheet and button`

---

### Task 10: The document screen and `?comment=`

**Files:**

- Create: `apps/web/src/comments/CommentsArea.tsx`, `CommentsArea.test.tsx`, `use-selected-thread.ts`
- Modify: `apps/web/src/editor/DocumentScreen.tsx`, `DocumentScreen.css`, `DocumentScreen.test.tsx`, `DocumentHeader` usage, `apps/web/src/editor/ContentEditor.tsx` (a `highlights: HighlightView` prop it passes to `setCommentHighlights`), `apps/web/src/routes/_signed-in/documents.$documentId.tsx`

**Interfaces:**

- Consumes: everything above; `useLayout`; `useAnnouncement`.
- Produces:
  - The route's `validateSearch` gives `{ comment?: string }` (a string, else absent).
  - `useSelectedThread(): { selected: string | null; select: (id: string | null) => void }` — `navigate({ search: …, replace: true })`.
  - `CommentsArea(props)` chooses the margin (desktop and room), the panel (desktop without room, tablet, or the button pressed where the margin shows) or the sheet (phone).
  - `DocumentScreen` computes `rights = commentRights(...)`, renders the toolbar when `rules.contentEditable` (full) or `rights.write` (comment only), the `CommentsButton` in the header when comments are loaded, and `CommentsArea`. It calls `resetComments()` on unmount.

- [ ] **Step 1: Write the failing tests** (`DocumentScreen.test.tsx`, extending its `comments` describe with `test/comment-devices`)

```ts
test.each([
  ['viewer', 'no toolbar, threads without controls'],
  ['commenter', 'a toolbar with only Comment'],
  ['editor', 'the full toolbar with Comment'],
])('a %s gets %s', () => {});
test('an editor with an outdated app may still comment', () => {});
test('after a contentError: no highlights, Comment disabled, threads listed oldest first and none detached, replies work', () => {});
test('a trashed document shows threads to its owner without controls', () => {});
test('selecting a thread puts ?comment= in the URL, replacing the entry', () => {});
test('opening ?comment= selects and scrolls to the thread, in each layout', () => {});
test('an unknown ?comment= is kept while syncing, then dropped once comments have synced', () => {});
test('clicking overlapping highlights selects the shortest', () => {});
test('Ctrl+Alt+M opens the composer; with a caret in a highlight, it moves focus to its thread', () => {});
test('posting focuses the new thread and announces it; deleting a thread’s last comment focuses the next', () => {});
test('a draft survives the margin turning into the panel, and is gone after leaving the document', () => {});
test('a commenter made a viewer loses the controls, and their draft stays in the store until they leave', () => {});
```

- [ ] **Step 2: Run to fail** — `pnpm --filter web test -- DocumentScreen CommentsArea`
- [ ] **Step 3: Implement.** Highlights: `shown` is the open threads' IDs, empty after a `contentError`; `selected` from the URL; `preview` from the composer's draft placed with `placeThread`. Clicks on the page call `threadsAt(state, posAtCoords)[0]` and select it. Drop an unknown `?comment=` only when `comments.connection` is `connected` and `synced`. Regenerate `routeTree.gen.ts` with the router plugin, never by hand.
- [ ] **Step 4: Run to pass**, then `pnpm typecheck && pnpm lint`.
- [ ] **Step 5: Commit** — `feat(web): comments on the document screen, and ?comment=`

---

### Task 11: Popovers close when Tab leaves them

**Files:**

- Modify: `apps/web/src/editor/ToolbarPopover.tsx`, `ToolbarPopover.test.tsx`; the comments sheet (Task 9) follows the same rule
- Test: `ColorPicker.test.tsx`, `LinkPopover.test.tsx` (one case each)

**Interfaces:**

- Produces: `ToolbarPopover` dismisses, without moving focus, on a `focusout` whose `relatedTarget` is outside the panel and not null (null is the browser's color picker or the window losing focus). `Menu` already closes on Tab and is unchanged. The comments sheet does the same, except while it holds a non-empty draft.

- [ ] **Step 1: Write the failing tests**

```ts
test('Tab out of the link field closes it and focus goes on', async () => {
  // open link popover; tab past its last control; popover gone; focus on the next toolbar control
});
test('Shift+Tab out of the color panel closes it', () => {});
test('focus going to the browser color picker keeps it open', () => {
  // fireEvent.focusOut(panelInput, { relatedTarget: null }) → still open
});
test('at phone width, Tab out of a sheet closes it', () => {});
test('the comments sheet stays open with a draft in it', () => {});
```

- [ ] **Step 2: Run to fail** — `pnpm --filter web test -- ToolbarPopover ColorPicker LinkPopover CommentsPanel`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit** — `fix(web): popovers close when Tab leaves them`

---

### Task 12: The reader's caret past a wrapped line (4.10a note)

**Files:**

- Modify: `packages/editor/src/read-only-selection.ts`
- Test: `apps/web/e2e/read-only-focus.e2e.ts` (layout is needed; jsdom has none)

**Cause:** a click past the end of a wrapped line puts the selection at the wrap, where `coordsAtPos` gives two places; the caret is drawn with side 1, at the next line's start.

**Interfaces:** the plugin's caret side is set from a pointer selection too: on `mouseup` with an empty selection, side −1 when `coordsAtPos(head, -1)` contains the pointer's `clientY` and `coordsAtPos(head, 1)` doesn't, else 1. Keyboard movement keeps its own rule.

- [ ] **Step 1: Write the failing test** — Chromium and Firefox: a viewer clicks to the right of a wrapped line's end; the `.read-only-caret`'s top equals that line's top (± 2 px), not the next.
- [ ] **Step 2: Run to fail** — `pnpm --filter web test:e2e -- read-only-focus`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run to pass**
- [ ] **Step 5: Commit** — `fix(editor): the reader's caret stays on the line clicked`

---

### Task 13: End to end, typing speed, and the manual checks (notes 2 and 3)

**Files:**

- Create: `apps/web/e2e/comments.e2e.ts`, `apps/web/e2e/comments-typing.e2e.ts`
- Modify: the 4.10c row of the slice plan (figures and results), only after the maintainer has seen them

- [ ] **Step 1: Write the flows** (`comments.e2e.ts`, two browser contexts, Chromium, Firefox and WebKit):
  - a commenter starts a thread; the owner sees it, replies and resolves it; it shows under Resolved;
  - a commenter comments while an editor, offline (`context.setOffline`), presses Enter before the phrase; after reconnecting both see the highlight on the same words;
  - a comment made offline arrives after reconnecting;
  - the thread stays, under "Text no longer in the document", when its text is deleted;
  - typing over the phrase with "bold" detaches it (Task 2) on both;
  - at a phone viewport, a highlight tap opens the sheet on that thread; `?comment=` opens it in a new context.
- [ ] **Step 2: Add WebKit (Q3).** In `apps/web/playwright.config.ts`, a `webkit` project (`browserName: 'webkit'`) matching `comments.e2e.ts` and `read-only-focus.e2e.ts`, and a `webkit-phone` project (`...devices['iPhone 15']`) matching `comments.e2e.ts`. In `.github/workflows/ci.yml`, install `chromium firefox webkit`. No dependency change: WebKit comes with the installed `@playwright/test`. Locally, once: `pnpm --filter @coauthor/web exec playwright install webkit`.
- [ ] **Step 3: Run** — `pnpm test:e2e -- comments read-only-focus`. Expected: PASS in every project. A failure only in WebKit is a Safari compatibility bug to fix here, not to skip.
- [ ] **Step 4: Measure typing (note 2).** `comments-typing.e2e.ts`, Chromium only: 1,500 paragraphs and 200 threads, highlights drawn, the margin showing; type 100 characters into the middle and read each keystroke's time from a `PerformanceObserver` on `event` entries (`keydown` to next paint). Log median and 95th percentile. Assert the median is under 16 ms (maintainer, 2026-12-17, Q2); it stays in the suite as a regression guard, Chromium only. Run it three times and note the figures.
- [ ] **Step 5: Optimize only if it fails.** The first suspects, in order: rebuilding decorations (Task 3 maps them), measuring margin cards on every transaction (measure only when placements change), `CommentsArea` re-rendering on each transaction (memoize on the placements map).
- [ ] **Step 6: The manual checks (note 3).** Set aside for now (maintainer, 2026-12-17). Leave a checklist in the PR for later: NVDA + Firefox on Windows (the Comment button and shortcut, the "Comments" region, each thread read as author and quote, announcements after post, resolve and delete, Escape back to the text), and an Android phone in Chrome (starting a thread, the sheet over the on-screen keyboard, tapping a highlight never opens the keyboard for a commenter). Say in the PR that VoiceOver, real Safari and iOS remain unchecked: no Mac or iOS device is available, and Playwright's WebKit is not Safari.
- [ ] **Step 7: Commit** — `test(web): comments end to end, and typing speed with many threads`

---

## Decisions (maintainer, 2026-12-17)

- **Q1 — Typing over a commented phrase:** re-type the kept letters (Task 2), each copy inserted before its old letter and the old one deleted after. Separate from 5.9, which reviews offline edits that overlap; this only has to merge safely with them.
- **Q2 — Typing speed:** optimize only if the median keystroke reaches 16 ms; `comments-typing.e2e.ts` stays in the suite, Chromium only.
- **Q3 — Compatibility:** WebKit joins Playwright for the comment flows, desktop and an iPhone-sized viewport (Task 13). The manual screen reader and device checks are set aside for now; no Mac or iOS device is available.
- **Q4 — Highlight colors:** `--co-comment-highlight`, `--co-comment-highlight-selected` and `--co-comment-underline` also go into the design system spec's color table (Task 3).
- **Q5 — Read-only editors:** an editor whose content is read-only but who may write comments gets the toolbar with only Comment.

## Changes to other documents

On this branch, once the work is done: the 4.10c row of the slice plan (typing figures), the design system spec's color table (Q4), and `.github/workflows/ci.yml` installing WebKit (Q3). Nothing for the maintainer to push: no migration, dependency or content schema change.
