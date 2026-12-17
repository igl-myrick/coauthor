# Read-only Focus Implementation Plan (task 4.10a)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only document can take focus and have its text selected from the keyboard, and other people see that reader's caret.

**Architecture:** One Tiptap extension in `packages/editor`, `ReadOnlySelection`, works only while the editor isn't editable. It moves the browser's own selection with `Selection.modify`, which ProseMirror then reads, so `yCursorPlugin` publishes it like any other. The reader's own caret is drawn over the page, not inside the text. The page stays `contenteditable="false"` throughout.

**Tech Stack:** TypeScript, Tiptap/ProseMirror, React, Vitest, React Testing Library, Playwright (Chromium and Firefox).

**Spec:** `docs/superpowers/specs/2026-12-16-comments-design.md` (approved 2026-12-16), sections "4.10a" and "Constraints".

## Global Constraints

- **Branch:** `feat/read-only-focus`, in the main checkout. Never commit to `main` or touch `production`.
- **Files:** `packages/editor`, `apps/web` and the docs named here. Nothing in `apps/server`, `packages/shared`, `packages/sync` or `supabase/`. Anything else: stop and ask.
- **No** new dependency, migration or content schema change. The extension adds no node, mark or attribute.
- **A read-only editor never changes content,** not even on the reader's own screen. The extension dispatches no document change and never sets `contenteditable`.
- **While the editor is editable the extension does nothing:** no attribute, no key handled, no caret drawn.
- Nothing about comments: no button, toolbar or comments `Y.Doc`. Those are 4.10b and 4.10c.
- **Styling:** custom CSS on ply and `--co-*` variables only. Focus outlines stay. Respect `prefers-reduced-motion`.
- **Unit test command:** `pnpm --filter @coauthor/web exec vitest run --project unit <file>`. The extension is tested in `apps/web`, as presence cursors are: `packages/editor`'s tests have no DOM.
- **Done when:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` and `pnpm test:e2e` pass, with local Supabase running (`pnpm supabase start`).

## Proven before planning

The design's first step, tried on 2026-12-16 with the real editor in Chromium and Firefox:

- `Selection.modify` works in the non-editable page, across wrapped lines, blocks, lists and right-to-left text, and ProseMirror picks the selection up. The design's fallback isn't needed.
- **It walks out of the page.** At the start or end it moves into whatever comes next on the screen, and `documentboundary` means the whole web page. So the extension puts the selection back if it leaves, and handles the document's own start, end and Ctrl+A itself.
- **A caret drawn as a decoration inside the text stops Firefox's word movement** (Ctrl+Shift+Right selects nothing). So the caret is drawn outside the text.

## Review Focus

1. **Another person's caret sits exactly where the reader's is, in Firefox:** it is drawn inside the text, so word movement may stick there. One more press must not be needed. Pinned in Task 3.
2. **Focus is on a link inside the read-only text:** arrows and Home scroll the page as usual, and Enter follows the link. The extension acts only when the page itself has focus. Pinned in Task 1.
3. **Alt+Left on Windows or Linux:** it still goes back in the browser. Only a Mac uses Option with arrows for words. Pinned in Task 1.
4. **The role changes while the reader has text selected** (viewer made editor, or the reverse): focus stays and the selection doesn't jump. Pinned in Task 1.
5. **Someone edits above the reader's caret, or the window is resized:** the drawn caret moves with its text. Pinned in Task 3.

## File Structure

| File                                                     | Responsibility                                                          |
| -------------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/editor/src/read-only-selection.ts` (new)       | The extension: `aria-readonly`, the keys, selection on focus            |
| `packages/editor/src/read-only-caret.ts` (new)           | The plugin view that draws the reader's caret                           |
| `packages/editor/src/editor-extensions.ts`               | Adds the extension to every content editor                              |
| `packages/editor/src/index.ts`                           | Exports `ReadOnlySelection`                                             |
| `apps/web/src/editor/ContentEditor.tsx`                  | `tabindex="0"` whether editable or not                                  |
| `apps/web/src/editor/ContentEditor.css`                  | The caret's look; the positioned ancestor it needs                      |
| `apps/web/src/editor/read-only-selection.test.tsx` (new) | Unit tests for both files                                               |
| `apps/web/e2e/read-only-focus.e2e.ts` (new)              | Keyboard selection, blocked changes and the visible caret, in a browser |
| `apps/web/playwright.config.ts`                          | Runs the new file in Chromium and Firefox                               |

---

### Task 1: Focus and keyboard selection

**Files:** Create `packages/editor/src/read-only-selection.ts`, `apps/web/src/editor/read-only-selection.test.tsx`. Modify `packages/editor/src/editor-extensions.ts`, `packages/editor/src/index.ts`, `apps/web/src/editor/ContentEditor.tsx`. Test also: `packages/editor/src/editor-extensions.test.ts` (its "adds no node, mark or attribute" test covers the new extension unchanged), `apps/web/src/editor/ContentEditor.test.tsx`.

**Interfaces — produces:**

```ts
// packages/editor/src/read-only-selection.ts
/** Keyboard selection in a read-only document. Does nothing while the editor is editable. */
export const ReadOnlySelection: Extension; // name: 'readOnlySelection'
```

`editorExtensions(doc, presence?)` keeps its signature and always includes it.

**Keys**, each also with Shift to extend instead of move. `modify(alter, direction, granularity)`:

| Key                                                      | Does                                               |
| -------------------------------------------------------- | -------------------------------------------------- |
| Left, Right                                              | `left` / `right`, `character`                      |
| Ctrl+Left, Right; on a Mac, Option                       | `left` / `right`, `word`                           |
| Up, Down                                                 | `backward` / `forward`, `line`                     |
| Home, End; on a Mac, also Cmd+Left, Right                | `backward` / `forward`, `lineboundary`             |
| Ctrl+Home, End; on a Mac, Cmd+Home, End and Cmd+Up, Down | The document's start or end, set directly          |
| Ctrl+A; on a Mac, Cmd+A                                  | From the document's start to its end, set directly |

Cmd with arrows isn't in the design; without it, Cmd+Left in a focused document would go back a page on a Mac **(call)**. Any other key or combination of modifiers is left alone.

- [ ] **Step 1: Write the failing tests.**

`ContentEditor.test.tsx`:

```tsx
test('a read-only editor can take focus and says it is read-only', async () => {
  const doc = docWithParagraph('Hello');
  const { textbox, rerender, onContentError } = renderEditor(doc, false);
  await waitFor(() => {
    expect(textbox().getAttribute('aria-readonly')).toBe('true');
  });
  expect(textbox().getAttribute('tabindex')).toBe('0');
  expect(textbox().getAttribute('contenteditable')).toBe('false');
  textbox().focus();
  expect(document.activeElement).toBe(textbox());

  rerender(<ContentEditor doc={doc} editable label={LABEL} onContentError={onContentError} />);
  await waitFor(() => {
    expect(textbox().getAttribute('contenteditable')).toBe('true');
  });
  expect(textbox().hasAttribute('aria-readonly')).toBe(false);
  expect(textbox().getAttribute('tabindex')).toBe('0');
  expect(document.activeElement).toBe(textbox());
});
```

`read-only-selection.test.tsx`. jsdom has no `Selection.modify`, so a stub on `Selection.prototype` records its calls, and can move the selection to a given node. Mount editors in `document.body`, build them with `editorExtensions(doc)`, and remove both after each test. Mock `isMacOS` through `navigator.platform`.

```ts
test.each([
  [{ key: 'ArrowRight' }, ['move', 'right', 'character']],
  [{ key: 'ArrowLeft', shiftKey: true }, ['extend', 'left', 'character']],
  [{ key: 'ArrowRight', ctrlKey: true, shiftKey: true }, ['extend', 'right', 'word']],
  [{ key: 'ArrowUp' }, ['move', 'backward', 'line']],
  [{ key: 'ArrowDown', shiftKey: true }, ['extend', 'forward', 'line']],
  [{ key: 'Home' }, ['move', 'backward', 'lineboundary']],
  [{ key: 'End', shiftKey: true }, ['extend', 'forward', 'lineboundary']],
])('%o moves the selection', (init, call) => {
  /* keydown: modify called once with call; default prevented */
});

test(
  'on a Mac, Option moves by word and Command by line' /* altKey → word; metaKey → lineboundary */,
);
test(
  'Alt with an arrow is left to the browser elsewhere' /* modify not called; default not prevented */,
);
test(
  'Ctrl+A selects the whole document' /* state.selection covers the first to the last text position */,
);
test(
  'Ctrl+Shift+Home extends to the start of the document' /* anchor kept; head at the first text position */,
);
test(
  'a move that leaves the document is put back' /* the stub moves to a node outside; selection as before */,
);
test(
  'keys do nothing while editable' /* modify not called for every row above; default not prevented */,
);
test(
  'keys inside a focused link are left alone' /* focus an <a> in the text; keydown bubbles; not handled */,
);
test(
  'a browser without Selection.modify leaves the keys alone' /* delete the stub; no throw, not prevented */,
);
test(
  'no key changes the document' /* Enter, Backspace, Delete, x, Ctrl+B, Ctrl+Z, paste event: getJSON() and the Y.Doc state vector unchanged */,
);
test(
  'becoming editable keeps focus and the selection' /* select 2–4 read-only, setEditable(true): same from, to and activeElement; and back */,
);
```

- [ ] **Step 2: Run them.** `... ContentEditor.test.tsx src/editor/read-only-selection.test.tsx`. Expected: FAIL; `aria-readonly` is null and `modify` is never called.

- [ ] **Step 3: Implement `ReadOnlySelection`** as one ProseMirror plugin, and add it to `editorExtensions`' base list and to `index.ts`.
  - `attributes`: `{ 'aria-readonly': 'true' }` when not editable, else none.
  - `handleDOMEvents.keydown`, since ProseMirror skips `handleKeyDown` in a read-only view. Return early when the editor is editable, `!view.hasFocus()`, or `Selection.modify` is missing.
  - Before moving: if the browser's selection isn't wholly inside `view.dom`, set it from `view.state.selection` first. After moving: if it left `view.dom`, restore what it was. Set it with `setBaseAndExtent` and `view.domAtPos`, keeping the direction.
  - The document's ends are `Selection.atStart(doc).from` and `Selection.atEnd(doc).to`.
  - After each handled key, scroll the selection's end into view: dispatch `tr.scrollIntoView()` once ProseMirror has read the new selection, guarded by `docChanged === false`.
  - `handleDOMEvents.focus`: in a zero-delay timer, if the browser's selection is outside `view.dom`, set it from ProseMirror's. The delay lets a click place its own selection first. Skip if the view was destroyed.

- [ ] **Step 4: In `ContentEditor.tsx`,** pass `coreExtensionOptions: { tabindex: { value: '0' } }` to `useEditor`.

- [ ] **Step 5: Run the tests.** Expected: PASS. Then `pnpm --filter @coauthor/editor test` and `pnpm typecheck`: PASS.

- [ ] **Step 6: Commit** as `feat(editor): select text in a read-only document with the keyboard`.

---

### Task 2: The reader's caret

**Files:** Create `packages/editor/src/read-only-caret.ts`. Modify `packages/editor/src/read-only-selection.ts`, `apps/web/src/editor/ContentEditor.css`. Test: `apps/web/src/editor/read-only-selection.test.tsx`, `apps/web/src/editor/content-css.test.ts`.

**Interfaces — produces:**

```ts
// packages/editor/src/read-only-caret.ts
/** Draws the reader's caret over a read-only page: a browser draws none there. */
export function readOnlyCaret(view: EditorView, isEditable: () => boolean): PluginView;
```

`ReadOnlySelection`'s plugin returns it from `view`.

- [ ] **Step 1: Write the failing tests.** jsdom lays nothing out, so stub `view.coordsAtPos` to return `{ left: 30, right: 30, top: 50, bottom: 70 }`, and the parent's `getBoundingClientRect` to start at `(10, 20)`.

```ts
test('shows a caret where the reader is', () => {
  // read-only, focused, selection empty: one .read-only-caret in view.dom.parentElement, not
  // inside view.dom; aria-hidden="true"; left 20px, top 30px, height 20px
});
test.each(['text is selected', 'the page loses focus', 'the editor becomes editable'])(
  'no caret once %s',
  () => {
    /* .read-only-caret is gone */
  },
);
test('destroying the editor removes the caret and its listeners', () => {
  // no .read-only-caret; a window resize afterwards doesn't throw
});
test('a position that cannot be measured draws no caret', () => {
  // coordsAtPos throws: no throw from dispatch, no caret
});
```

`content-css.test.ts`: `.content-editor` has `position: relative`; `.read-only-caret` has `position: absolute`, `pointer-events: none` and a `var(--co-page-color)` color; its animation sits only inside `@media (prefers-reduced-motion: no-preference)`.

- [ ] **Step 2: Run them.** Expected: FAIL, no `.read-only-caret`.

- [ ] **Step 3: Implement `readOnlyCaret`.** A `<span class="read-only-caret" aria-hidden="true">` appended to `view.dom.parentElement`, placed from `view.coordsAtPos(selection.head)` relative to that parent. Redraw on the plugin view's `update`, on the page's `focus` and `blur`, and when a `ResizeObserver` on `view.dom` reports. Recreate the element on each move, so the blink restarts visible.

- [ ] **Step 4: Style it.** 2px wide, `background: var(--co-page-color)`, blinking once a second.

- [ ] **Step 5: Run the tests.** Expected: PASS.

- [ ] **Step 6: Commit** as `feat(editor): show the reader's caret in a read-only document`.

---

### Task 3: In real browsers

**Files:** Create `apps/web/e2e/read-only-focus.e2e.ts`. Modify `apps/web/playwright.config.ts` (add the file to both projects' `testMatch`).

**Consumes:** `signIn`, `createDocument`, `editorOf` (`e2e/app.ts`), `readUsers` (`e2e/users.ts`), `setLocalGrant` and `ADMIN_DATABASE_URL` (`@coauthor/server/local-stack`), as in `access-changes.e2e.ts`.

- [ ] **Step 1: Write the tests.** Shared setup: Ana creates a document with a random suffix in its title and types `Hello brave new world`, Enter, `Second line`; she adds Ben through the share dialog **as viewer**; Ben opens it and sees the banner "You can view this document". Use two contexts, closed in `finally`, and `ONE_SYNC` timeouts for anything waiting on a pull.

```ts
test('a viewer selects and reads with the keyboard, and changes nothing', async ({ browser }) => {
  // Ben: focus the Title's neighbor and press Tab until the page has focus (at most 15 times).
  // Control+Home, then Control+Shift+ArrowRight: getSelection() trimmed is "Hello".
  // Again twice: "Hello brave new". ArrowUp from the first line and Control+Home keep the
  // selection inside the page.
  // Control+End, then Shift+Home: "Second line".
  // Copy: the page's `copy` event carries "Second line".
  // Type "x", Enter, Backspace, Control+X; dispatch a paste and a drop with text/plain "pasted":
  // Ben's text is unchanged, and after Ana types "!" and Ben sees it, Ana's holds no "pasted".
});

test("an editor sees a viewer's caret, and it doesn't get in the way", async ({ browser }) => {
  // Ben focuses the page, Control+Home: on Ana's page a .presence-caret with Ben's name shows.
  // Ana clicks her page and presses Control+Home, so her caret is drawn where Ben's is.
  // Ben presses Control+Shift+ArrowRight once: his selection trimmed is "Hello".
});

test("the viewer's own caret follows its text", async ({ browser }) => {
  // Ben focuses the page, Control+End: .read-only-caret is visible.
  // Ana adds a line at the top: Ben's caret's y grows.
  // Ben's window narrows to 375 px: the caret is still level with "Second line" (within 2 px).
  // Ana makes him an editor through setLocalGrant: no .read-only-caret, and he can type.
});
```

- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web exec playwright test read-only-focus`. Expected: PASS in both browsers, **except** possibly the second test in Firefox (Review Focus 1).

- [ ] **Step 3: If Firefox sticks at another person's caret,** fix it in `ReadOnlySelection`: when a `word` move leaves the selection exactly where it was, and it isn't at that end of the document, make one `character` move in the same direction and then the `word` move again. Add a unit test: a stub that ignores the first `word` call gets `word`, `character`, `word`. If Firefox doesn't stick, add nothing.

- [ ] **Step 4: Run everything in "Done when".** Expected: all pass.

- [ ] **Step 5: Commit** as `test(web): read-only focus and selection end to end`.

---

## Finishing

Report what was built, the files changed and the tests added. There is no migration to push. Mention for review: the Cmd+arrow keys on a Mac, which can't be tested here.
