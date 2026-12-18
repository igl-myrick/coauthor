# Threads One at a Time Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hide comment threads by default and open one at a time beside its highlight, with a per-device Show all threads setting, a Lost view, a "moved to Lost" message with Undo, and the two fixes found testing 4.10c.

**Architecture:** `CommentsArea` gains a `card` mode, the default, that floats one thread (or the new-thread composer) over the page beside its text; 4.10c's margin and auto-opened panel become the Show all threads layouts. The setting lives in the per-device preferences store. The message is driven by a hook that watches editor transactions for threads going from placed to detached after this person's own edit.

**Tech Stack:** React 19, Tiptap/ProseMirror, `@tiptap/y-tiptap`, Zustand (UI and preferences stores), TanStack Router, ply, Vitest + React Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-threads-one-at-a-time-design.md` (builds on `docs/superpowers/specs/2026-12-16-comments-design.md`, 4.10c)

## Global Constraints

- Branch `feat/threads-one-at-a-time` from an up-to-date `main`, no worktree. Never commit to `main`.
- No new dependency, migration, or content schema change. If one turns out to be needed, stop and ask.
- Styling with ply only (`PLY.md`); custom CSS uses ply's custom properties, never hard-coded colors. No switch class exists in ply: the setting is a labelled `<input type="checkbox" role="switch">`.
- Animation by `opacity` and `transform` only, about 150 ms; none under `prefers-reduced-motion: reduce`.
- Copy, exactly: view names **Open**, **Lost**, **Resolved**; setting **Show all threads**; message **Thread moved to Lost.** or **{n} threads moved to Lost.** with a button **Undo**; reply field placeholder **Reply…**; phone sheet button **All comments**; empty Lost view **No lost comments**.
- Code and docs say "detached thread"; "Lost" is only the word users see (glossary). Never "orphaned"; never "deleted" for a thread.
- Nothing moves focus or scrolls except what this person did (4.10c rule stands). The message never takes focus.
- Popovers close when Tab moves focus out of them; one holding unposted text stays open (comments design, "Popovers and Tab").
- Done means `pnpm typecheck && pnpm lint && pnpm test` pass, and `pnpm test:e2e` for the comment flows.

## Review Focus

1. **The message after an undo or redo that detaches threads.** Undoing your own typing can remove the text a thread was made on. The message's Undo must take back _that_ change (so it runs redo), not reach further back. Pinned in Task 6.
2. **A card whose highlight scrolls off screen or moves under someone else's edit.** The card must stay beside its text (it is inside the scrolling page, positioned from the highlight), not float at a stale place. Pinned in Task 4.
3. **A selected thread that becomes detached while its card is open** (its text deleted by someone else). The card must close without moving focus if focus wasn't in it; the thread is then under Lost. Pinned in Task 5.
4. **Show all threads toggled while a reply is half written.** The text must survive the card becoming a margin card, and the other way round. Pinned in Task 5.
5. **Clicking inside a highlight while making a selection** (dragging across one). No card opens unless the selection is empty, as 4.10c's click rule. Pinned in Task 5.

---

## File structure

| File                                                                                 | Change                                                    |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `apps/web/src/comments/use-selected-thread.ts`                                       | `resetScroll: false`                                      |
| `apps/web/src/preferences-store.ts`                                                  | `showAllThreads`                                          |
| `apps/web/src/ui-store.ts`                                                           | `panelView` gains `'lost'`                                |
| `apps/web/src/comments/CommentsPanel.tsx` (+ `.css`)                                 | Open · Lost · Resolved, the setting, the one-thread sheet |
| `apps/web/src/comments/CommentThread.tsx` (+ `.css`)                                 | collapsed reply field                                     |
| `apps/web/src/comments/ThreadCard.tsx`, `ThreadCard.css` (new)                       | the floating card                                         |
| `apps/web/src/comments/CommentsArea.tsx`                                             | modes, selection rules                                    |
| `packages/editor/src/comment-tracking.ts`, `text-recording.ts`                       | `newlyDetached`, `ownEdit`                                |
| `apps/web/src/comments/use-lost-notice.ts`, `LostNotice.tsx`, `LostNotice.css` (new) | the message                                               |
| `apps/web/src/editor/DocumentScreen.tsx`                                             | renders `LostNotice`                                      |
| `apps/web/e2e/comments.e2e.ts`, `comments-typing.e2e.ts`, `app.ts`                   | flows                                                     |

---

### Task 1: Selecting a thread keeps the page where it is

**Files:**

- Modify: `apps/web/src/comments/use-selected-thread.ts`
- Test: `apps/web/e2e/comments.e2e.ts`

- [ ] **Step 1: Write the failing Playwright test** in the `on a computer` describe, using the file's existing helpers to make a document of about 80 paragraphs with a thread on paragraph 70:

```ts
test('selecting a thread far down the page keeps the page where it is', async ({ page }) => {
  // …document with a thread on paragraph 70, opened as its owner…
  const highlight = page.locator('.comment-highlight').first();
  await highlight.scrollIntoViewIfNeeded();
  const before = await scrollTop(page); // the page area's scrollTop, or window.scrollY
  expect(before).toBeGreaterThan(500);
  await highlight.click();
  await expect(page).toHaveURL(/[?&]comment=/);
  expect(await scrollTop(page)).toBeGreaterThan(before - 50);
});
```

`scrollTop` reads whichever element scrolls the document page (find it in `DocumentScreen`; add the helper to `e2e/app.ts`). This test runs before Task 5 changes what a click shows, so with the 4.10c margin; it must still pass after Task 5.

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm --filter @coauthor/web test:e2e -- comments.e2e.ts -g "keeps the page" --project=chromium`
Expected: FAIL, the scroll position is near 0 after the click.

- [ ] **Step 3: Pass `resetScroll: false`** in `useSelectedThread`'s `navigate` call, and say why in its comment (the router resets scroll on every navigation).

- [ ] **Step 4: Run it again**

Expected: PASS in chromium, firefox and webkit.

- [ ] **Step 5: Commit** `fix(web): selecting a thread keeps the page where it is`

---

### Task 2: The Show all threads setting

**Files:**

- Modify: `apps/web/src/preferences-store.ts`
- Test: `apps/web/src/preferences-store.test.ts`

**Interfaces:**

- Produces: `PreferencesState.showAllThreads: boolean` (default `false`), `PreferencesState.setShowAllThreads(show: boolean): void`. Persisted under the existing key; `partialize` and `merge` include it.

- [ ] **Step 1: Write the failing tests**

```ts
test('Show all threads is off until chosen, and remembered', () => {
  const store = createPreferencesStore();
  expect(store.getState().showAllThreads).toBe(false);
  store.getState().setShowAllThreads(true);
  expect(JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY)!).state.showAllThreads).toBe(
    true,
  );
  expect(createPreferencesStore().getState().showAllThreads).toBe(true);
});

test.each(['yes', 1, null])('a stored Show all threads of %j is ignored', (value) => {
  localStorage.setItem(
    PREFERENCES_STORAGE_KEY,
    JSON.stringify({ state: { showAllThreads: value }, version: 0 }),
  );
  expect(createPreferencesStore().getState().showAllThreads).toBe(false);
});
```

- [ ] **Step 2: Run and watch them fail**

Run: `pnpm --filter @coauthor/web test -- preferences-store`
Expected: FAIL, `showAllThreads` is undefined.

- [ ] **Step 3: Add the field, setter, `partialize` and `merge` entries** (a non-boolean stored value gives `false`). Don't change `theme`'s handling: `public/theme-init.js` reads it.

- [ ] **Step 4: Run again.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): a per-device Show all threads setting`

---

### Task 3: The panel's Lost view and setting, and the reply field

**Files:**

- Modify: `apps/web/src/ui-store.ts` (`panelView: 'open' | 'lost' | 'resolved'`), `apps/web/src/comments/CommentsPanel.tsx`, `CommentsPanel.css`, `CommentThread.tsx`, `CommentThread.css`
- Test: `CommentsPanel.test.tsx`, `CommentThread.test.tsx`, `ui-store.test.ts`

**Interfaces:**

- Consumes: Task 2's `showAllThreads`, `setShowAllThreads`.
- Produces: `CommentsPanel` prop `only?: string | null`: on the sheet, show only that thread with an **All comments** button that clears it (`onShowAll: () => void`). `panelView` `'lost'`.

- [ ] **Step 1: Write the failing panel tests**
  - `'the views are Open, Lost and Resolved'`: three `aria-pressed` buttons with those names.
  - `'Open lists only threads on the page'`: with one placed and one detached thread, Open shows one `article`; no "Text no longer in the document" heading.
  - `'Lost lists detached, then waiting threads, under their headings'`: after clicking **Lost**, both headings in that order, each with its thread; with none, **No lost comments**.
  - `'Show all threads is a switch at the top of the panel'`: `getByRole('switch', { name: 'Show all threads' })` is unchecked; clicking it sets the preference to `true`.
  - `'the sheet can show one thread, and All comments shows the rest'`: `variant="sheet" only="a"` shows one `article`; clicking **All comments** calls `onShowAll`.

- [ ] **Step 2: Write the failing reply-field tests** in `CommentThread.test.tsx`
  - `'the reply field opens into the composer, and Cancel closes it'`: a `textbox` is absent; a button **Reply…** is present. Clicking it shows the `Reply` textbox, focused. Typing, then **Cancel**, removes the textbox and the draft; **Reply…** has focus.
  - `'a reply being written stays open'`: with a draft `reply:<id>` already in the UI store, the textbox shows without clicking.
  - `'Escape in the reply closes it and keeps focus in the thread'`.

- [ ] **Step 3: Run and watch them fail**

Run: `pnpm --filter @coauthor/web test -- CommentsPanel CommentThread ui-store`
Expected: FAIL on the new tests only.

- [ ] **Step 4: Implement.** The panel's Open view no longer renders `OffPageThreads`; Lost renders it, with its own empty text. The switch sits in `comments-panel-header` above the view buttons. When a thread selected from a link or the page is detached or waiting, `CommentsArea`'s reveal sets `panelView: 'lost'` (it already does this for resolved). The reply field: a `btn btn-ghost btn-sm` **Reply…** button while not replying and no draft exists; replying is local state, opened by the button, closed by Cancel or Escape (focus back to the button).

- [ ] **Step 5: Update existing tests** that expected detached threads under Open (`CommentsPanel.test.tsx`, `DocumentScreen.test.tsx`) to open Lost first. Run `pnpm --filter @coauthor/web test`. Expected: PASS.

- [ ] **Step 6: Commit** `feat(web): a Lost view, the Show all threads switch, and a reply field that opens`

---

### Task 4: The thread card

**Files:**

- Create: `apps/web/src/comments/ThreadCard.tsx`, `ThreadCard.css`
- Test: `apps/web/src/comments/ThreadCard.test.tsx`

**Interfaces:**

- Produces:

```ts
export function ThreadCard(props: {
  editor: Editor;
  /** The text it is beside: a thread's placement, or the composer's. */
  from: number;
  to: number;
  /** Unposted text inside: then outside clicks and Tab leaving don't close it. */
  holdsText: boolean;
  onClose: (how: 'escape' | 'outside' | 'tab') => void;
  children: ReactNode;
}): ReactElement;
```

- [ ] **Step 1: Write the failing tests** (a real editor in jsdom, as `CommentsMargin.test.tsx` does; stub `coordsAtPos` as that file does)
  - `'sits below its text, its left edge at the text's start, inside the page'`: with the text at top 300 / left 120 and the page 640 wide, the card's `style.top` is below 300 + line height, `style.left` is `120 - pageLeft`; with the text near the right edge, the card's right edge stays inside the page.
  - `'goes above its text when there is no room below'`.
  - `'is laid over the page and never changes its width'`: rendering the card leaves the page element's width unchanged (assert the card is `position: absolute` inside the page area, not a flex sibling).
  - `'follows its text when an edit above moves it'`: insert a paragraph before the text; after a frame, `top` has changed.
  - `'closes on Escape, an outside click, and Tab out'`: each calls `onClose` with its reason.
  - `'holding text, it stays open on an outside click and Tab out, but not Escape from outside the composer'`.
  - `'a click inside does not close it'`.

- [ ] **Step 2: Run and watch them fail**

Run: `pnpm --filter @coauthor/web test -- ThreadCard`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement.** The card renders in the page area (a portal into the element `pageArea` refers to, which is `position: relative`), class `thread-card`, `role` none (the `CommentThread` inside is the `article`). Position from `editor.view.coordsAtPos(from)` and `coordsAtPos(to)` relative to the page area, recomputed once per frame after editor updates and on resize, writing `style` only when it changes (as `CommentsMargin` does). Outside clicks are `pointerdown` on the document outside the card and not on a `.comment-highlight` (a click on another highlight opens that one instead). Tab out is `focusout` whose `relatedTarget` is outside the card.
      CSS: `@keyframes thread-card-in { from { opacity: 0; transform: translateY(4px) } }`, 150 ms `ease-out`; removed under `prefers-reduced-motion: reduce`. Width as a margin card (18.5rem), max `calc(100% - 1rem)`. Background, border, radius and shadow from the same `--ply-*` variables the margin cards use.

- [ ] **Step 4: Run again.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): a thread card beside its text`

---

### Task 5: One thread at a time in `CommentsArea`

**Files:**

- Modify: `apps/web/src/comments/CommentsArea.tsx`
- Test: `apps/web/src/editor/DocumentScreen.test.tsx` (where the 4.10c layout tests live), `CommentsMargin.test.tsx` only if its setup changes

**Interfaces:**

- Consumes: `showAllThreads` (Task 2), `panelView: 'lost'` and `CommentsPanel`'s `only` / `onShowAll` (Task 3), `ThreadCard` (Task 4).

Modes, from `layout`, `room`, `showAllThreads`, `panelOpen`, the selected thread and the composer:

|                                               | Show all threads off                                                          | Show all threads on                                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `panelOpen`                                   | panel (sheet on phones), as 4.10c                                             | same                                                                                                               |
| desktop with room, panel closed               | card for the selected placed thread or the composer; else nothing             | margin, as 4.10c                                                                                                   |
| desktop without room, or tablet, panel closed | card, as above                                                                | panel, opened once with the document; closing it hides it until the document is next opened (a ref, not the store) |
| phone, panel closed                           | sheet with `only` = the selected placed thread, or the composer; else nothing | as 4.10c (nothing until the button)                                                                                |

- [ ] **Step 1: Write the failing tests.** Existing 4.10c layout tests set `showAllThreads: true` first (seed `localStorage`), so they keep describing the margin. New tests, with the setting off:
  - `'a document opens with no threads showing, and the page at full width'`: no `complementary` region; the page area has no margin beside it.
  - `'a click on a highlight opens its thread in a card'`: one `article`, the URL has `?comment=`; the highlight has `comment-highlight-selected`.
  - `'the shortcut in a highlight opens its card and moves focus into it'`.
  - `'Escape closes the card, clears ?comment= and returns focus to the text'`; `'an outside click closes it'`; `'another highlight's click switches the card'`.
  - `'a ?comment= link opens its card'`; `'a link to a detached thread opens the panel on Lost'`.
  - `'the composer opens as a card; posting turns it into the thread's card, focused'`.
  - `'someone else's new thread opens no card'`.
  - `'selecting a thread in the panel scrolls to its highlight and opens no card; closing the panel opens it'`.
  - `'turning Show all threads on keeps the selected thread and its reply text'` (and off) (Review Focus 4).
  - `'a card whose thread is detached by someone else closes, without moving focus'` (Review Focus 3).
  - `'a drag across a highlight opens no card'` (Review Focus 5).
  - `'with the setting on and no room, the panel opens with the document; closed, it stays closed'`.
  - Phone: `'a highlight opens the sheet with only its thread; All comments shows the rest'`.

- [ ] **Step 2: Run and watch them fail**

Run: `pnpm --filter @coauthor/web test -- DocumentScreen`
Expected: the new tests FAIL; the 4.10c tests pass with the setting on.

- [ ] **Step 3: Implement the modes.** `reveal(id)` opens the panel only where the panel is the layout (setting on without room, or a thread that isn't placed); otherwise it selects. Closing a card calls `onSelect(null)`; Escape then focuses the editor. A selected thread that stops being placed while its card shows clears the selection without moving focus unless focus was inside. Drafts are keyed by thread, so carrying text over needs no work beyond keeping the selection. `later(id)` keeps scrolling to the selected thread's highlight when selected from the panel (`editor.view.domAtPos` or the `[data-thread-id]` highlight, `scrollIntoView({ block: 'nearest' })`).

- [ ] **Step 4: Run all web tests**

Run: `pnpm --filter @coauthor/web test`
Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): threads open one at a time; Show all threads brings the margin back`

---

### Task 6: "Thread moved to Lost. Undo"

**Files:**

- Modify: `packages/editor/src/comment-tracking.ts`, `packages/editor/src/text-recording.ts`
- Create: `apps/web/src/comments/use-lost-notice.ts`, `LostNotice.tsx`, `LostNotice.css`
- Modify: `apps/web/src/editor/DocumentScreen.tsx`
- Test: `apps/web/src/editor/comment-tracking.test.ts`, `apps/web/src/comments/use-lost-notice.test.tsx`, `LostNotice.test.tsx`

**Interfaces:**

- Produces, from `@coauthor/editor/comments`:
  - `newlyDetached(before: ReadonlyMap<string, Placement>, after: ReadonlyMap<string, Placement>): string[]`: IDs placed in `before` and detached in `after`.
  - `editOrigin(transaction: Transaction): 'own' | 'undo' | 'redo' | 'others' | null`: `null` when the document didn't change; from `ySyncPluginKey`'s meta (`isChangeOrigin`, `isUndoRedoOperation`; the undo manager's stack tells undo from redo, or the history plugin's meta, whichever y-tiptap 3.3.1 exposes; settle by a test).
- Produces, in `apps/web`: `useLostNotice(editor: Editor): { count: number; undo: () => void; dismiss: () => void } | null`.

Rules (spec, "When your edit detaches threads"): after a transaction with origin `own`, `undo` or `redo`, threads newly detached in it or in the tracker's transaction right after show the notice, replacing any earlier one. Its Undo runs `undo` for `own` and `redo`, and `redo` for `undo`. It goes after 8 s, on the next transaction of this person's that changes the text, and on Undo; others' edits don't end it.

- [ ] **Step 1: Write the failing editor tests** in `comment-tracking.test.ts` (two real editors on synced docs, as the file does):
  - `'newlyDetached lists threads whose text is gone'`.
  - `'editOrigin tells this person's edit, undo and redo from others''`.

- [ ] **Step 2: Write the failing hook and component tests**
  - `'deleting a thread's text shows "Thread moved to Lost."'`; three at once shows **3 threads moved to Lost.**
  - `'Undo brings back the text and the highlight, and the notice goes'`.
  - `'typing again ends it; someone else's typing doesn't'`.
  - `'it goes after 8 seconds'` (fake timers).
  - `'nothing for someone else's deletion'`.
  - `'an undo that detaches a thread shows it, and its Undo redoes'` (Review Focus 1).
  - `LostNotice`: `role="status"`; rendering it doesn't move focus; the **Undo** button is a real button.

- [ ] **Step 3: Run and watch them fail**

Run: `pnpm --filter @coauthor/web test -- comment-tracking lost-notice LostNotice`
Expected: FAIL, the functions don't exist.

- [ ] **Step 4: Implement.** `newlyDetached` beside `mapPlacements`; `editOrigin` beside the existing `isChangeOrigin` check in `text-recording.ts`, exported through `comments.ts`. The hook listens to `editor.on('transaction')`, compares `threadPlacements` before and after, and remembers the origin of the last transaction that changed the document. `LostNotice` is fixed at the bottom center of the screen, above the phone's own controls, with the text and a `btn btn-secondary btn-sm` **Undo**, and fades in as the card does. `DocumentScreen` renders it when the editor is ready and the person may write content.

- [ ] **Step 5: Run all tests**

Run: `pnpm typecheck && pnpm lint && pnpm test`
Expected: PASS.

- [ ] **Step 6: Commit** `feat(web): say when your edit moves threads to Lost, with Undo`

---

### Task 7: End to end

**Files:**

- Modify: `apps/web/e2e/comments.e2e.ts`, `apps/web/e2e/comments-typing.e2e.ts`, `apps/web/e2e/app.ts`

- [ ] **Step 1: Turn Show all threads on** for the existing 4.10c flows and the typing test (seed `localStorage` before the page loads; a helper in `app.ts`). Run them. Expected: PASS unchanged.

- [ ] **Step 2: Add the new flows** (Chromium, Firefox and WebKit; the phone one on `webkit-phone`):
  - `'a highlight opens its thread in a card, and a reply is posted there'`.
  - `'deleting a thread's text shows the message; Undo brings the highlight back'`.
  - `'Show all threads brings the margin back, and it stays on after a reload'`.
  - On the phone: `'a highlight opens the sheet with only its thread'` (update the existing phone test).

- [ ] **Step 3: Run**

Run: `pnpm test:e2e`
Expected: PASS. WebKit may flake when all four projects run in parallel (seen in 4.10c); re-run WebKit alone before treating a failure as real.

- [ ] **Step 4: Commit** `test(web): threads one at a time, end to end`

---

### Task 8: Docs

**Files:**

- Modify: `docs/superpowers/specs/2026-12-17-threads-one-at-a-time-design.md` (status line: built), `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (4.10f: done, with anything a ruling changed)

- [ ] **Step 1: Record what was built** and any rulings that changed the design.
- [ ] **Step 2: Commit** `docs: 4.10f built`
