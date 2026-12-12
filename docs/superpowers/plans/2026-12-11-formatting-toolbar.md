# Formatting Toolbar Implementation Plan (task 4.2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** editors and owners format text from a toolbar above the page (every §3.1 format, both color pickers with presets and a custom color, and links), preset colors show on the page in the theme's values, and pasted black text follows the theme.

**Architecture:** `packages/editor` gains only the pasted-black rule. In `apps/web/src/editor`, a pure `readToolbarState(editor)` feeds a `Toolbar` through `useEditorState`. The toolbar is a `role="toolbar"` with roving focus. Paragraph style and "More" use the shared `Menu`, which is extended with downward placement, checkbox entries and access to its button. Text color, highlight and link each open a `ToolbarPopover`, which is a top-layer panel on desktop and tablet and a bottom sheet on phones. On phones the toolbar is fixed above the on-screen keyboard through `visualViewport`.

**Tech Stack:** TypeScript, React, Tiptap 3.35.1 (`useEditorState` from `@tiptap/react`), ply, `lucide-react`, Vitest, React Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-11-formatting-toolbar-design.md` (approved 2026-12-11).

## Global Constraints

- **Branch:** `feat/formatting-toolbar` in the worktree `../coauthor-formatting-toolbar`, from `main` at `dec4c17`. Run `pnpm install` there first. Never commit to `main` or touch `production`.
- **Files:** only `packages/editor/src/text-color.ts` and its tests, `apps/web/src/editor/**`, `apps/web/src/shell/Menu.tsx`, `Menu.css`, `Menu.test.tsx`, `apps/web/src/theme/theme.css` (preset values only, and only if the contrast test fails), and `apps/web/e2e/**` with `apps/web/playwright.config.ts`. For anything else, stop and ask.
- **Dependencies:** none added, removed or changed.
- **No content schema change:** no node, mark or attribute; `CONTENT_SCHEMA_VERSION` unchanged; `schema.test.ts` untouched. Content changes only through editor commands.
- **Shown only when** `screenRules(...).contentEditable` is true and the editor is ready. Viewers, commenters, outdated apps, refused connections and locked editors get no toolbar.
- **Words (exact):** toolbar `Formatting`; `Paragraph style` with `Normal text`, `Heading 1`, `Heading 2`, `Heading 3`; `Bold`, `Italic`, `Underline`, `Text color`, `Highlight`, `Bulleted list`, `Numbered list`, `Link`, `More`; in More: `Strikethrough`, `Inline code`, `Code block`, `Blockquote`, `Checklist` (checkboxes) and `Horizontal rule` (item); swatches `Red`, `Orange`, `Yellow`, `Green`, `Blue`, `Purple`, `Pink`, `Gray`, then `None`, `Custom…`; link field `Link address`, buttons `Apply`, `Remove link`; error `Enter a web or email address`.
- **Shortcuts announced** with `aria-keyshortcuts`, both platforms: Bold `Control+B Meta+B`, Italic `Control+I Meta+I`, Underline `Control+U Meta+U`, Highlight `Control+Shift+H Meta+Shift+H`, Bulleted list `Control+Shift+8 Meta+Shift+8`, Numbered list `Control+Shift+7 Meta+Shift+7`, Link `Control+K Meta+K`.
- **Design system:** ply classes from `PLY.md` only (`.btn-group joined`, `btn-ghost btn-icon`); theme variables, never hard-coded colors; 44 × 44 px minimum targets; 8 px radius (`--ply-radius-md`) on toolbar buttons; Lucide icons at 18 px with stroke 1.75 and `aria-hidden`; each icon-only button has a tooltip (`title` or the shell's tooltip pattern) with the same words as its `aria-label`.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` with local Supabase running, plus `pnpm test:e2e`.

## Review Focus

1. **Tapping a toolbar button on a phone blurs the editor first.** If the bar hides on blur, the tap lands on nothing. The bar stays shown while focus is in the editor, the toolbar, or one of its open popovers or sheets. Pinned in Task 8 (`stays shown when focus moves from the editor into the toolbar`).
2. **An address with a port or path but no scheme** (`example.com:8080/a`) must become `https://example.com:8080/a`, not be read as the scheme `example.com:` and refused. Pinned in Task 6 (`a host with a port is not a scheme`).
3. **A highlight with no color** (Mod+Shift+H, or pasted `<mark>`) shows as yellow on the page and checks Yellow in the picker, and None removes it. Pinned in Task 4 (`a plain highlight reads as yellow`) and Task 2 (`a plain mark renders yellow`).
4. **Dragging in the native color picker** fires many `input` events. It must write one change, on `change`. Pinned in Task 5 (`custom applies once, on change`).
5. **The existing menus** (account menu, document-row menu) must behave exactly as before after `Menu` is extended. Pinned in Task 3: the existing `Menu.test.tsx` passes unchanged, and `placement defaults to above`.

---

### Task 1: Pasted black becomes no color; `unsetTextColor` tested

**Files:**

- Modify: `packages/editor/src/text-color.ts`
- Test: `packages/editor/src/color-attributes.test.ts`

**Interfaces:**

- Produces: `parseTextColor(element)` returns `null` when the inline style color normalizes to `#000000`. Signature unchanged.

- [ ] **Step 1: Write the failing tests** in `describe('text color attribute')`:

```ts
it('drops pasted black, in any form', () => {
  for (const color of ['#000000', '#000', 'rgb(0, 0, 0)', 'black', 'rgba(0,0,0,1)']) {
    expect(parseTextColor(el({}, { color }))).toBeNull();
  }
});
it('keeps near-black and a black preset name untouched', () => {
  expect(parseTextColor(el({}, { color: '#0d0d0d' }))).toBe('#0d0d0d');
  expect(parseTextColor(el({ 'data-text-color': 'gray' }, { color: '#000000' }))).toBe(
    'preset:gray',
  );
});
it('does not drop black highlights', () => {
  expect(parseHighlightColor(el({}, { backgroundColor: '#000000' }))).toBe('#000000');
});
```

Add a `describe('unsetTextColor')` using an `Editor` over `getSchema([StarterKit, TextStyleWithColor, TextColor])` (as the existing preset-span test builds one):

```ts
it('removes the color and the empty textStyle mark', () => {
  // content: one paragraph, "red" with textStyle { color: 'preset:red' }; select all
  editor.commands.selectAll();
  expect(editor.commands.unsetTextColor()).toBe(true);
  expect(editor.getJSON().content?.[0]?.content?.[0]?.marks).toBeUndefined();
});
```

- [ ] **Step 2: Run them and see the black tests fail**

Run: `pnpm --filter @coauthor/editor test -- color-attributes`
Expected: FAIL on `drops pasted black` only.

- [ ] **Step 3: Implement.** In `parseTextColor`, return `null` when the result of `parseColorAttribute` is `'#000000'` _and_ the element has no `data-text-color` attribute. Add a one-line comment naming the reason (Google Docs stamps `color:#000000` on plain text; maintainer, 2026-12-11).

- [ ] **Step 4: Run the package's tests**

Run: `pnpm --filter @coauthor/editor test`
Expected: PASS, including `schema.test.ts` and `convergence.test.ts`, unchanged.

- [ ] **Step 5: Commit**

```bash
git add packages/editor/src/text-color.ts packages/editor/src/color-attributes.test.ts
git commit -m "feat(editor): pasted black text follows the theme; test unsetTextColor"
```

---

### Task 2: Preset colors on the page, and the contrast check

**Files:**

- Modify: `apps/web/src/editor/ContentEditor.css`
- Modify (only if Step 4 fails): `apps/web/src/theme/theme.css`
- Test: `apps/web/src/editor/content-colors-css.test.ts` (new)

**Interfaces:**

- Consumes: `PRESET_COLORS` from `@coauthor/editor`; `contrast`, `valueIn` from `apps/web/src/test/css-contrast.ts`.

- [ ] **Step 1: Write the failing tests** in `content-colors-css.test.ts`, reading `ContentEditor.css?raw` and `../theme/theme.css?raw`:

```ts
test.each(PRESET_COLORS)('%s has a text rule and a highlight rule', (name) => {
  expect(css).toMatch(
    new RegExp(String.raw`\[data-text-color='${name}'\]\s*\{\s*color:\s*var\(--co-text-${name}\)`),
  );
  expect(css).toMatch(
    new RegExp(
      String.raw`mark\[data-highlight-color='${name}'\]\s*\{\s*background-color:\s*var\(--co-highlight-${name}\)`,
    ),
  );
});
test('a plain mark renders yellow', () => {
  expect(css).toMatch(
    /mark:not\(\[data-highlight-color\]\)\s*\{[^}]*background-color:\s*var\(--co-highlight-yellow\)/,
  );
});
test('text inside a highlight keeps its own color', () => {
  expect(css).toMatch(/\.content-editor mark\s*\{[^}]*color:\s*inherit/);
});
test('no hard-coded colors', () => {
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});
describe.each(["[data-theme='coauthor-dark']", "[data-theme='coauthor-light']"])(
  '%s presets',
  (theme) => {
    const page = valueIn(themeCss, theme, '--co-page-bg');
    const body = valueIn(themeCss, theme, '--co-page-color');
    test.each(PRESET_COLORS)('%s text is at least 4.5:1 on the page', (name) => {
      expect(contrast(valueIn(themeCss, theme, `--co-text-${name}`), page)).toBeGreaterThanOrEqual(
        4.5,
      );
    });
    test.each(PRESET_COLORS)('body text is at least 4.5:1 on %s highlight', (name) => {
      expect(
        contrast(body, valueIn(themeCss, theme, `--co-highlight-${name}`)),
      ).toBeGreaterThanOrEqual(4.5);
    });
  },
);
```

- [ ] **Step 2: Run and see the rule tests fail**

Run: `pnpm --filter @coauthor/web test -- content-colors-css`
Expected: FAIL on the rule tests. The contrast tests are expected to pass (the builder check measured 5.01–12.14:1 and 6.26–14.59:1).

- [ ] **Step 3: Add the rules** to `ContentEditor.css`: one `.content-editor [data-text-color='<name>']` and one `.content-editor mark[data-highlight-color='<name>']` rule per preset, in `PRESET_COLORS` order; `.content-editor mark:not([data-highlight-color])` with `background-color: var(--co-highlight-yellow)`; and `.content-editor mark { color: inherit; }`. Comment: an unknown preset has no rule, so it shows no color (slice plan §3.1).

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter @coauthor/web test -- content-colors-css theme-css`
Expected: PASS. If a contrast test fails, adjust only that value in `theme.css`, keeping its hue, and note the old and new values in the commit message.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/editor/ContentEditor.css apps/web/src/editor/content-colors-css.test.ts
git commit -m "feat(web): preset text colors and highlights show on the page"
```

---

### Task 3: `Menu` opens below, holds checkboxes, and lends its button

**Files:**

- Modify: `apps/web/src/shell/Menu.tsx`, `apps/web/src/shell/Menu.css`
- Test: `apps/web/src/shell/Menu.test.tsx` (add tests; existing tests unchanged)

**Interfaces:**

- Produces:

  ```ts
  export type MenuEntry =
    | { kind: 'item'; label: string; onSelect: () => void; disabled?: boolean | undefined }
    | { kind: 'radio'; label: string; checked: boolean; onSelect: () => void }
    | { kind: 'checkbox'; label: string; checked: boolean; onSelect: () => void }
    | { kind: 'group'; label: string; entries: MenuEntry[] };
  // New optional props on Menu:
  placement?: 'above' | 'below';             // default 'above'
  buttonRef?: Ref<HTMLButtonElement>;        // merged with Menu's own ref
  buttonTabIndex?: number;                   // passed to the button; omitted when undefined
  ```

- [ ] **Step 1: Write the failing tests**

- `placement defaults to above`: open a menu without `placement`; the popover has `data-placement="above"` and `--menu-bottom` set.
- `placement below sets the top from the button`: with `placement="below"`, the popover has `data-placement="below"` and `--menu-top` equal to the button's `getBoundingClientRect().bottom` (mock the rect).
- `a checkbox entry is a menuitemcheckbox`: `role="menuitemcheckbox"`, `aria-checked="true"` when checked; selecting it calls `onSelect` and closes the menu.
- `the button takes a ref and a tab index`: a `createRef` gets the `<button>`, which has `tabIndex === -1` when `buttonTabIndex={-1}`.
- On a phone (`installMatchMedia(false, 375)`), `placement="below"` still renders `data-variant="sheet"`.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @coauthor/web test -- Menu`
Expected: the new tests FAIL; the existing ones PASS.

- [ ] **Step 3: Implement.** `place()` sets `--menu-top` (button bottom) for `below` and `--menu-bottom` as today for `above`. The popover gets `data-placement`. In `Menu.css`, `[data-variant='popover'][data-placement='below']` uses `top: calc(var(--menu-top) + var(--ply-space-xs))`, `bottom: auto` and `max-height: calc(100dvh - var(--menu-top) - 2 * var(--ply-space-xs))`. Checkbox entries render like radios (`role="menuitemcheckbox"`, `aria-checked`), and share the radio's check style: extend that selector to both roles.

- [ ] **Step 4: Run the web tests**

Run: `pnpm --filter @coauthor/web test -- Menu AccountMenu DocumentList PhoneNavigation`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/shell/Menu.tsx apps/web/src/shell/Menu.css apps/web/src/shell/Menu.test.tsx
git commit -m "feat(web): menus can open below, hold checkboxes and lend their button"
```

---

### Task 4: Toolbar state from the editor

**Files:**

- Create: `apps/web/src/editor/toolbar-state.ts`
- Test: `apps/web/src/editor/toolbar-state.test.ts`

**Interfaces:**

- Produces:

  ```ts
  export type BlockStyle = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'other';
  export type ToolbarState = {
    block: BlockStyle;
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    code: boolean;
    bulletList: boolean;
    orderedList: boolean;
    taskList: boolean;
    codeBlock: boolean;
    blockquote: boolean;
    /** `editor.getAttributes('textStyle').color` if it is a valid stored color, else null. */
    textColor: StoredColor | null;
    /** The highlight's color; a highlight with no color reads as 'preset:yellow'; no highlight is null. */
    highlight: StoredColor | null;
    /** The link's href at the selection, or null. */
    link: string | null;
  };
  export function readToolbarState(editor: Editor): ToolbarState;
  export function useToolbarState(editor: Editor): ToolbarState; // useEditorState({ editor, selector: ({ editor }) => readToolbarState(editor) })
  ```

  `block` is `'other'` inside a code block or anything not a paragraph or heading 1–3.

- [ ] **Step 1: Write the failing tests** against a headless `new Editor({ extensions: contentExtensions, content })` (no Collaboration needed):

- `reads marks at the selection`: bold+italic text selected → `bold` and `italic` true, others false.
- `reads the block style`: in an H2 → `'heading2'`; in a code block → `'other'`.
- `reads list and block types`: in a task item → `taskList` true; in a blockquote → `blockquote` true.
- `reads stored colors`: `preset:red` text → `textColor: 'preset:red'`; `#123456` → `'#123456'`; `preset:teal` (unknown) → `'preset:teal'`.
- `a plain highlight reads as yellow`: highlight mark with `color: null` → `highlight: 'preset:yellow'`; no highlight → `null`.
- `reads the link`: cursor inside a link to `https://a.example` → `link: 'https://a.example'`.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @coauthor/web test -- toolbar-state`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement** with `editor.isActive(...)` and `editor.getAttributes(...)`, validating colors with `toStoredColor`.

- [ ] **Step 4: Run and pass**

Run: `pnpm --filter @coauthor/web test -- toolbar-state`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/editor/toolbar-state.ts apps/web/src/editor/toolbar-state.test.ts
git commit -m "feat(web): read the formatting at the selection for the toolbar"
```

---

### Task 5: Toolbar popover and the color picker

**Files:**

- Create: `apps/web/src/editor/ToolbarPopover.tsx`, `apps/web/src/editor/ToolbarPopover.css`
- Create: `apps/web/src/editor/ColorPicker.tsx`, `apps/web/src/editor/ColorPicker.css`
- Test: `apps/web/src/editor/ColorPicker.test.tsx`

**Interfaces:**

- Produces:

  ```ts
  /** A non-modal panel (role="dialog") under `anchorRef`, in the top layer as Menu's popover is; a bottom sheet on phones. Rendered only while open. Escape or a pointerdown outside both panel and anchor calls onDismiss and returns focus to the anchor. */
  export function ToolbarPopover(props: {
    anchorRef: RefObject<HTMLElement | null>;
    label: string;
    onDismiss: () => void;
    children: ReactNode;
  }): ReactNode;

  /** A toolbar button that opens the picker. The button shows the current color in a bar under its icon. */
  export function ColorPicker(props: {
    kind: 'text' | 'highlight'; // label 'Text color' | 'Highlight'; icon baseline | highlighter
    current: StoredColor | null;
    onPick: (color: StoredColor) => void; // the caller runs the command with focus back in the editor
    onClear: () => void;
    buttonRef?: Ref<HTMLButtonElement>;
    tabIndex?: number;
    keyShortcuts?: string;
  }): ReactNode;
  ```

- [ ] **Step 1: Write the failing tests** in `ColorPicker.test.tsx`:

- `opens a named radio group of the eight presets`: click `Text color`; `getByRole('radiogroup', { name: 'Text color' })` holds radios named `Red`…`Gray` in that order.
- `the current preset is checked`: `current="preset:blue"` → `Blue` has `aria-checked="true"`; `current="#123456"` and `current="preset:teal"` → no radio checked.
- `a swatch picks its preset and closes`: click `Green` → `onPick('preset:green')`; the dialog is gone.
- `arrow keys move between swatches`: focus `Red`, ArrowRight → `Orange` focused; ArrowLeft from `Red` → `Gray`.
- `None clears`: click `None` → `onClear` called once.
- `custom applies once, on change`: fire `input` three times on the `Custom…` color input, then `change` with `#336699` → `onPick` called once with `'#336699'`.
- `custom starts at the current custom color`: `current="#123456"` → the input's value is `#123456`.
- `Escape closes without a change and focuses the button`: no `onPick` or `onClear`; `document.activeElement` is the `Text color` button.
- `highlight swatches are named the same`: `kind="highlight"` opens a radiogroup named `Highlight`.
- `on a phone it is a sheet`: `installMatchMedia(false, 375)` → the panel has `data-variant="sheet"`.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @coauthor/web test -- ColorPicker`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `ToolbarPopover`, then `ColorPicker`.** `ToolbarPopover` places itself as `Menu` does with `placement="below"` (`--popover-top`, `--popover-left` from the anchor's rect; `popover="manual"` when supported; `useLayout() === 'phone'` → `data-variant="sheet"`). Its CSS mirrors `Menu.css`'s popover and sheet rules on the same variables. In `ColorPicker`, swatches are `<button role="radio">` with roving `tabIndex`; on open, focus goes to the checked swatch, or `Red`. Text swatches show an "A" colored `var(--co-text-<name>)` on `var(--co-page-bg)`; highlight swatches are filled with `var(--co-highlight-<name>)`. A checked swatch also shows a Lucide `check`. The custom input is `<input type="color" aria-label="Custom color">` labelled visibly `Custom…`. It listens only to the native `change` event, attached with `addEventListener('change')` through a ref, because React's `onChange` on inputs fires on every `input`.

- [ ] **Step 4: Run and pass**

Run: `pnpm --filter @coauthor/web test -- ColorPicker`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/editor/ToolbarPopover.* apps/web/src/editor/ColorPicker.*
git commit -m "feat(web): color picker with eight presets, none and a custom color"
```

---

### Task 6: Link address and the link popover

**Files:**

- Create: `apps/web/src/editor/link-address.ts`
- Create: `apps/web/src/editor/LinkPopover.tsx`, `apps/web/src/editor/LinkPopover.css`
- Test: `apps/web/src/editor/link-address.test.ts`, `apps/web/src/editor/LinkPopover.test.tsx`

**Interfaces:**

- Consumes: `ToolbarPopover` (Task 5); `isAllowedLinkUri` from `@coauthor/editor`.
- Produces:

  ```ts
  /** What the user typed, as an address the schema allows, or null. */
  export function linkAddress(input: string): string | null;
  /** Applies `href`: over a selection; over the whole link at an empty cursor in one; else inserts `text` linked. Returns the command's result. */
  export function applyLink(editor: Editor, href: string, text: string): boolean;
  /** Removes the whole link at the selection. */
  export function removeLink(editor: Editor): void;

  export function LinkPopover(props: {
    editor: Editor;
    anchorRef: RefObject<HTMLElement | null>;
    current: string | null; // ToolbarState.link
    onDone: () => void; // closes the popover; called after Apply, Remove link, and dismiss
  }): ReactNode;
  ```

  `linkAddress` rules: trim; empty → `null`. If it matches `/^[a-z][a-z0-9+.-]*:\/\//i` or `/^mailto:/i`, keep it. Else, if it matches `/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/`, prefix `mailto:`. Else prefix `https://`. Return the result only if `isAllowedLinkUri` accepts it.

- [ ] **Step 1: Write the failing tests**

`link-address.test.ts`:

```ts
test.each([
  ['example.com', 'https://example.com'],
  ['  example.com/a  ', 'https://example.com/a'],
  ['http://a.example', 'http://a.example'],
  ['ana@example.com', 'mailto:ana@example.com'],
  ['mailto:ana@example.com', 'mailto:ana@example.com'],
])('%s → %s', (input, href) => expect(linkAddress(input)).toBe(href));
test('a host with a port is not a scheme', () => {
  expect(linkAddress('example.com:8080/a')).toBe('https://example.com:8080/a');
});
test.each(['', '   ', 'javascript:alert(1)', 'file:///etc/passwd'])('refuses %j', (input) => {
  expect(linkAddress(input)).toBeNull();
});
```

`LinkPopover.test.tsx` (a headless editor over `contentExtensions`):

- `applies to the selection`: select "here" in "click here", type `example.com`, press Enter → "here" has link `https://example.com`; `onDone` called.
- `edits the whole link from an empty cursor`: cursor inside a link → the field holds its href; changing it updates the whole link.
- `inserts linked text with nothing selected`: empty cursor outside links, apply `ana@example.com` → the text `ana@example.com` is inserted, linked to `mailto:ana@example.com`.
- `refuses a disallowed address`: `javascript:alert(1)` → `Enter a web or email address` is shown (linked to the field by `aria-describedby`), the document is unchanged, `onDone` not called.
- `Remove link shows only inside a link and removes all of it`.
- `Escape closes and returns focus to the editor`.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @coauthor/web test -- link-address LinkPopover`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement** `link-address.ts`, then `LinkPopover` as a `<form>` inside `ToolbarPopover` (label `Link`): field `Link address` (autofocused, starting at `current ?? ''`), `Apply` (submit), and `Remove link` when `current !== null`. Commands use `editor.chain().focus()`; for an empty cursor in a link, `extendMarkRange('link')` first.

- [ ] **Step 4: Run and pass**

Run: `pnpm --filter @coauthor/web test -- link-address LinkPopover`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/editor/link-address.* apps/web/src/editor/LinkPopover.*
git commit -m "feat(web): link popover; bare addresses get https:// or mailto:"
```

---

### Task 7: The toolbar, on the document screen

**Files:**

- Create: `apps/web/src/editor/Toolbar.tsx`, `apps/web/src/editor/Toolbar.css`
- Modify: `apps/web/src/editor/DocumentScreen.tsx` (render it between the banners and the page)
- Test: `apps/web/src/editor/Toolbar.test.tsx`; `apps/web/src/editor/DocumentScreen.test.tsx` (add tests)

**Interfaces:**

- Consumes: `useToolbarState` (Task 4), `Menu` with `placement`, `checkbox`, `buttonRef`, `buttonTabIndex` (Task 3), `ColorPicker` (Task 5), `LinkPopover` (Task 6).
- Produces: `export function Toolbar(props: { editor: Editor }): ReactNode`. Task 8 adds the phone variant to this same component.

- [ ] **Step 1: Write the failing tests**

`Toolbar.test.tsx` (render `ContentEditor` and `Toolbar` together, as `ContentEditor.test.tsx` renders the editor):

- `is a toolbar named Formatting`, with controls in order: `Paragraph style`, `Bold`, `Italic`, `Underline`, `Text color`, `Highlight`, `Bulleted list`, `Numbered list`, `Link`, `More`.
- `each toggle applies its format and shows it`: for `Bold`, `Italic`, `Underline`, `Bulleted list`, `Numbered list`: select text, click → the mark or node is in `editor.getJSON()`, and the button has `aria-pressed="true"`.
- `Paragraph style names the current style and changes it`: in a paragraph the button reads `Normal text`; choosing `Heading 2` makes an H2, and the button reads `Heading 2`.
- `More holds the rarer formats`: the `More` menu opens below (`data-placement="below"`), and has checkboxes `Strikethrough`, `Inline code`, `Code block`, `Blockquote`, `Checklist` with `aria-checked` from the state, plus the item `Horizontal rule`, which inserts one.
- `colors run the commands`: picking `Red` from `Text color` sets `preset:red`; `None` from `Highlight` removes the highlight.
- `arrow keys move along the toolbar`: only one control has `tabIndex` 0; ArrowRight from `Bold` focuses `Italic`; End focuses `More`; Home focuses `Paragraph style`.
- `Mod+K in the editor opens the link popover`: keyDown `k` with `ctrlKey` on the editor → `Link address` field is focused.
- `announces shortcuts`: `Bold` has `aria-keyshortcuts="Control+B Meta+B"`.

`DocumentScreen.test.tsx`:

- `an owner gets the toolbar`; `a viewer, a commenter, an outdated app and a content error get none`: assert `queryByRole('toolbar', { name: 'Formatting' })` for each case, using the existing setups in this file.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @coauthor/web test -- Toolbar DocumentScreen`
Expected: FAIL.

- [ ] **Step 3: Implement `Toolbar`.** Groups in `.btn-group joined` with `btn-ghost btn-icon` buttons, `aria-pressed` on toggles, Lucide icons (`bold`, `italic`, `underline`, `list`, `list-ordered`, `link`, `ellipsis`, and an icon for paragraph style plus its current name as text). Every command is `editor.chain().focus().<command>().run()`. Buttons call `preventDefault` on `mousedown`, so the editor keeps its selection. Roving focus: an ordered list of control refs, with one `tabIndex` 0, and ArrowLeft/ArrowRight (wrapping), Home and End. ArrowDown stays with the `Menu` buttons, which open their menus. Mod+K: a `keydown` listener on `editor.view.dom` for `k` with `ctrlKey || metaKey` opens the link popover and calls `preventDefault`. In `DocumentScreen`, render `{rules.contentEditable && editor !== null && lease.content.status === 'loaded' && <Toolbar editor={editor} />}` after the banners, before the `<article>`.
      `Toolbar.css`: centered, page width; `position: sticky; top: 56px` (the document header's `min-height`, `DocumentHeader.css`); `z-index: 9`, under the header's 10; solid `var(--ply-bg-surface)` with `var(--co-border-strong)` border and `--ply-radius-lg`.

- [ ] **Step 4: Run and pass**

Run: `pnpm --filter @coauthor/web test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/editor/Toolbar.* apps/web/src/editor/DocumentScreen.tsx apps/web/src/editor/DocumentScreen.test.tsx
git commit -m "feat(web): formatting toolbar above the page for editors and owners"
```

---

### Task 8: The toolbar on phones

**Files:**

- Create: `apps/web/src/editor/use-keyboard-inset.ts`
- Modify: `apps/web/src/editor/Toolbar.tsx`, `apps/web/src/editor/Toolbar.css`
- Test: `apps/web/src/editor/use-keyboard-inset.test.ts`; `apps/web/src/editor/Toolbar.test.tsx` (add tests); `apps/web/src/editor/toolbar-css.test.ts` (new)

**Interfaces:**

- Produces: `export function useKeyboardInset(): number`: `max(0, innerHeight − (visualViewport.offsetTop + visualViewport.height))`, updated on the viewport's `resize` and `scroll`; `0` without `visualViewport`.

- [ ] **Step 1: Write the failing tests**

- `use-keyboard-inset.test.ts`: with a stubbed `window.visualViewport` (`height` 400, `offsetTop` 0, `innerHeight` 700) → `300`; after a `resize` event to `height` 700 → `0`; with no `visualViewport` → `0`.
- `Toolbar.test.tsx`, at `installMatchMedia(false, 375)`:
  - `on a phone it sits at the bottom, shown while editing`: the toolbar has `data-variant="bottom"`; it is `hidden` until the editor has focus, and shown after `editor.commands.focus()`.
  - `stays shown when focus moves from the editor into the toolbar`: focus the editor, then focus `Bold` (fire `focusout` on the editor with `relatedTarget` = `Bold`) → still shown; then blur to `document.body` → hidden after the next animation frame.
  - `stays shown while a color sheet is open`.
  - `sets the keyboard inset`: the toolbar's style has `--toolbar-inset: 300px` with the stubbed viewport above.
- `toolbar-css.test.ts`: in the `@media (max-width: 767px)` block, `.toolbar[data-variant='bottom']` has `position: fixed`, `bottom: var(--toolbar-inset)`, `overflow-x: auto` and `flex-wrap: nowrap`; its `max-height` is at most `4rem`, so the page's existing `4rem` bottom padding (`DocumentScreen.css`) keeps the last line clear; no hard-coded colors.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @coauthor/web test -- use-keyboard-inset Toolbar toolbar-css`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement.** With `useLayout() === 'phone'`: `data-variant="bottom"`, and `hidden` unless active. Active turns on at the editor's `focus` event or a `focusin` inside the toolbar. On the editor's `blur` or a `focusout` from the toolbar, check after `requestAnimationFrame` whether `document.activeElement` is inside the editor, the toolbar, or an open `ToolbarPopover`/`Menu` sheet; if none, turn it off. Keep it on while any popover or menu is open. Pass `useKeyboardInset()` as `--toolbar-inset`. Bottom-bar CSS also uses `padding-bottom: env(safe-area-inset-bottom)`.

- [ ] **Step 4: Run and pass**

Run: `pnpm --filter @coauthor/web test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/editor/use-keyboard-inset.* apps/web/src/editor/Toolbar.* apps/web/src/editor/toolbar-css.test.ts
git commit -m "feat(web): on phones the toolbar sits above the keyboard while editing"
```

---

### Task 9: End-to-end: formatting survives a reload, at desktop and phone sizes

**Files:**

- Create: `apps/web/e2e/formatting.e2e.ts`
- Modify: `apps/web/playwright.config.ts` (add `formatting.e2e.ts` to the `chromium` project's `testMatch`)

**Interfaces:**

- Consumes: `signIn`, `createDocument`, `editorOf` (`apps/web/e2e/app.ts`), `readUsers().ana`.

- [ ] **Step 1: Write the tests**

- `formatting from the toolbar survives a reload`: sign in as Ana, create `Formatting check`, type `Hello world` in the editor, select `world` (double-click), click `Bold`, then `Text color` → `Red`. Reload. `editorOf(page, 'Formatting check').locator('strong [data-text-color="red"], [data-text-color="red"] strong')` is visible, and its computed `color` equals the theme's `--co-text-red` (read with `getComputedStyle(document.documentElement)`).
- `on a phone the toolbar sits at the bottom while editing`: `page.setViewportSize({ width: 375, height: 740 })`, sign in, create a document, click into the editor → `getByRole('toolbar', { name: 'Formatting' })` is visible, and its bounding box's bottom is within 1 px of the viewport's height.

- [ ] **Step 2: Run them**

Run: `pnpm supabase start` (if not running), then `pnpm --filter @coauthor/web test:e2e -- formatting`
Expected: PASS for both. A failure here is a bug in Tasks 2, 7 or 8: fix it there, not in the test.

- [ ] **Step 3: Run the definition of done**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check && pnpm test:e2e`
Expected: all PASS, with no new lint warnings.

- [ ] **Step 4: Commit**

```bash
git add apps/web/e2e/formatting.e2e.ts apps/web/playwright.config.ts
git commit -m "test(web): formatting survives a reload; the phone toolbar sits at the bottom"
```

When finishing, report what was built, the files changed, the tests added, and any `theme.css` value changed by Task 2. There is no migration.
