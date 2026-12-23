# Formatting toolbar (task 4.2)

Status: approved by the maintainer · 2026-12-11

Slice plan task 4.2, "Formatting toolbar" (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` §4, content schema §3.1). Layout and components from the design system (`docs/superpowers/specs/2026-12-07-design-system-design.md` §3.6–3.8, §4.4, §4.5, §6). Terms follow `GLOSSARY.md`.

Decisions marked **(call)** were made by this document's author, not the maintainer; flag any you want changed.

## Intent

Since 2.3 the editor can be formatted only with keyboard shortcuts. Many formats in the content schema have no shortcut at all, text color has none, and highlight has only Tiptap's Mod+Shift+H, which applies a highlight with no color. Phone users have no shortcuts. This task adds the toolbar the design system places above the page. It offers every format in slice plan §3.1, including both color pickers with the eight presets and a custom color. It also closes three items the maintainer left from PR #15: pasted black text, ply's `mark` color inside a highlight, and the untested `unsetTextColor`.

## Goals

1. Editors and owners who can edit see a toolbar with every §3.1 format: paragraph style (Normal text, Heading 1–3), bold, italic, underline, text color, highlight, bulleted list, numbered list, link, and a "More" menu with strikethrough, inline code, code block, blockquote, checklist and horizontal rule. Hard break stays on Shift+Enter only.
2. Each control shows the state at the selection: toggles use `aria-pressed`, and the paragraph style button names the current style.
3. **Text color and highlight pickers:** eight presets in a fixed order, "None", and "Custom…" for any `#rrggbb`. The current color is marked by a check as well as by its color, and every swatch is named ("Red").
4. **Preset colors show on the page.** Today the editor writes `data-text-color` and `data-highlight-color`, but no CSS maps them to `--co-text-*` and `--co-highlight-*`, so presets currently show as no color. Each preset renders in the current theme's value. An unknown preset still renders as no color (slice plan §3.1).
5. **Link:** a small popover with a URL field, Apply, and Remove link (when the selection is in a link). Only the addresses the schema allows (`isAllowedLinkUri`) are applied.
6. **Pasted black text becomes no color** (maintainer, 2026-12-11, option A). A text color of exactly `#000000` parsed from HTML (paste now, import in 4.12) is dropped, so the text follows the theme.
7. **Text inside a highlight keeps its own color.** Content `mark` elements use `color: inherit`, so ply's `--ply-color-mark` no longer overrides a text color (PR #15).
8. **Phones:** the toolbar is pinned to the bottom of the screen, above the on-screen keyboard, while the editor has focus. It is one row that scrolls sideways, with "More" at the end (design system §4.5).
9. The preset values pass the design system's contrast rules in both themes (§3.8): text at least 4.5:1 on the page, and body text at least 4.5:1 on each highlight. A value that fails is adjusted in `theme.css` without a new decision (§3.8, §10).

## Non-goals

- The Comment button, and anything commenters see (4.10). Until then commenters, like viewers, see no toolbar.
- Undo and redo buttons. The design's list leaves them out; keyboard undo works through Yjs undo.
- Keyboard shortcuts beyond StarterKit's, except Mod+K for the link popover **(call)**.
- Images and tables (later or never in V1).
- Recent or saved custom colors.
- Import and export (4.12), beyond sharing the paste rule.

## Anti-goals

- Any change to the content schema: no new node, mark or attribute, and no `CONTENT_SCHEMA_VERSION` bump. Every command the toolbar needs already exists.
- Writing content any way but through editor commands (the Yjs update path, `CLAUDE.md`).
- Showing a control a user can't use: no toolbar for anyone who can't edit, including an outdated app, a refused connection, or a locked editor.
- Colors that show state by color alone (design system §5).
- Flooding the document with one update per pixel while the user drags in the native color picker.

## Constraints

- **Installed versions:** Tiptap 3.35.1 (`@tiptap/react`'s `useEditorState` is available), `lucide-react` and `ply-css` as pinned. No new dependency.
- **Highlight with no color:** `HighlightColor` keeps Tiptap's Mod+Shift+H (`toggleHighlight()` with no color), and a pasted plain `<mark>` also parses with `color: null`. It renders with ply's `--ply-color-mark-bg`, whose values in both themes equal the yellow preset's highlight values.
- **Existing commands** (`packages/editor`): `setTextColor`/`unsetTextColor` (`text-color.ts`) and `setHighlightColor`/`unsetHighlight` (`highlight-color.ts`) accept only stored colors (`preset:<name>` or `#rrggbb`). `PRESET_COLORS` gives the eight names in display order. Links validate through `isAllowedLinkUri` and StarterKit's link config (`content-extensions.ts`).
- **Who may edit** is already computed in `DocumentScreen`'s `screenRules` (`contentEditable`). The toolbar shows exactly when that is true and the editor is ready.
- **`Menu`** (`apps/web/src/shell/Menu.tsx`) is the WAI-ARIA menu button with roving focus. It is a top-layer popover on desktop and tablet and a bottom sheet on phones. Paragraph style and "More" use it, extended in this task (maintainer, 2026-12-11; see "Menu changes").
- **Breakpoints and layout:** `useLayout()` and `PHONE_QUERY` (`apps/web/src/shell/layout.ts`).
- **Design system:** `.btn-group joined` and `btn-ghost btn-icon` for the bar (§6); 8 px radius for toolbar buttons (§3.6); every target at least 44 × 44 px (§3.6); Lucide icons at 16–20 px; icon-only buttons have an `aria-label` and a tooltip with the same words (§3.7); only ply classes and theme variables (`PLY.md`).
- **One component per task** (`CLAUDE.md`): this task touches `apps/web/src/editor` (the toolbar, its parts, `DocumentScreen` wiring, `ContentEditor.css`), `apps/web/src/shell/Menu.tsx` and `Menu.css` with their tests (the three extensions below; maintainer, 2026-12-11), `apps/web/src/theme/theme.css` (only preset values that fail the contrast check), and `packages/editor/src/text-color.ts` with its tests (the paste rule).

## Approaches

1. **A toolbar with its own small color popover** (chosen by the maintainer, 2026-12-11). The toolbar reads editor state through `useEditorState`. Paragraph style and "More" reuse `Menu`. Each color picker and the link field get their own popover, since a swatch grid with a color input isn't a menu. The cost is a second popover pattern beside `Menu`, kept small and with the same open and close behavior.
2. **Swatches as a new entry kind in `Menu`.** This gives one popover implementation, but a menu is the wrong accessibility pattern for a color input. (`Menu` is still extended in small ways for the toolbar's plain menus; see "Menu changes".)

Not considered further: Tiptap's floating bubble menu (the design wants a fixed bar), and a hand-built color wheel (a new dependency or a lot of code, while the native `<input type="color">` works everywhere, phones included).

For pasted black, the maintainer picked option A over dropping all near-black colors (threshold tuning, could strip a chosen navy) and lifting contrast when colors are displayed (collaborators would see different colors, much more work).

## Design

### Toolbar

- A `role="toolbar"` with `aria-label="Formatting"` and roving focus (arrow keys move between controls, Tab leaves the bar) **(call)**. Groups, in order: paragraph style · bold, italic, underline · text color, highlight · bulleted list, numbered list · link · More.
- Tools that change whole lines (paragraph style, lists, checklist, blockquote, code block, indenting), by button or shortcut, leave out a line the selection only touches: one it ends at the very start of, or starts at the very end of. Their buttons show the state of the same lines. **(maintainer, 2026-12-22; such a line was changed too, though nothing in it looked selected)** An empty line the selection starts on counts **(call)**.
- It renders between the banners and the page, centered to the page's width. On desktop and tablet it is sticky under the document header, so it stays in reach in a long document **(call)**.
- Each button runs its command with focus back in the editor (`chain().focus()…`), so the selection is kept and typing continues.
- Tooltips use the button's words. Shortcuts are announced with `aria-keyshortcuts`, not added to the name **(call)**.
- State comes from one `useEditorState` selector returning plain values (which marks are active, the block type, the current text and highlight colors, whether the selection is in a link), so the bar re-renders only when one of those changes.

### Menu changes

The maintainer approved extending `Menu` in this task (2026-12-11), since as built it opens only upward, has no on/off entries and hides its button. Three additions, each backward compatible, so the account menu and row menus behave exactly as before:

- **Placement:** a `placement` prop, `'above'` (today's behavior, the default) or `'below'`. With `'below'` the popover opens under its button, with its max height from the space below. On phones it is still a bottom sheet.
- **Checkbox entries:** a `{ kind: 'checkbox'; label; checked; onSelect }` entry, rendered as `role="menuitemcheckbox"` with `aria-checked` and a visible check. "More" uses it for strikethrough, inline code, code block, blockquote and checklist. Horizontal rule stays a plain item.
- **The button joins the toolbar's roving focus:** a `buttonRef` and a `buttonTabIndex` prop (or a forwarded ref, the builder's choice), so the toolbar can move focus to the menu button and give it `tabIndex` 0 or −1.

Existing `Menu` tests keep passing unchanged, and new tests cover each addition.

### Color pickers

One component, used twice (text color and highlight), opened from a toolbar button that shows the current color under its icon.

```
Text color
[✓ A red][A orange][A yellow][A green]
[A blue ][A purple][A pink  ][A gray ]
[ None ]   [ Custom… ]
```

- The eight swatches are one radio group named "Text color" or "Highlight". Text swatches show an "A" in the preset's text value on the page color. Highlight swatches are filled with the preset's highlight value. Both use the `--co-*` variables, so they follow the theme.
- The current color is checked. A highlight with no color is treated as yellow: the Yellow swatch is checked, the button shows yellow, and a content rule renders `mark:not([data-highlight-color])` with `--co-highlight-yellow`, so it falls under the same contrast check. Mod+Shift+H stays **(call, after the builder check)**. A custom color or an unknown preset checks no swatch. With a mixed selection, the color reported by `editor.getAttributes` (where the selection starts) is shown **(call)**.
- "None" runs `unsetTextColor` or `unsetHighlight`.
- "Custom…" is a native `<input type="color">`, starting at the color that shows now: a custom color, a preset's, or the page's own (2026-12-22; it started at black, and a color input says nothing when the color picked is the one it had, so picking black could do nothing). A picked color waits for **Apply**, which shows with **Cancel** once a color is picked and has focus when the browser's color window closes **(maintainer, 2026-12-22; it applied as that window closed, with nothing to say so)**. Cancel, Escape and a click outside change nothing. Presets and None still apply at once.
- Choosing a swatch or None closes the popover and returns focus to the editor. Escape or an outside click closes it without a change and returns focus to its button.
- On phones the popover is a bottom sheet, like `Menu` there **(call)**.

### Link popover

- Opened by the link button or Mod+K **(call)**. The field holds the current link's address, if any.
- **Apply:** a bare email address (`name@host`, no scheme) gets `mailto:` **(call, after the builder check)**; any other address with no scheme gets `https://` (as `defaultProtocol` does for autolinks). If `isAllowedLinkUri` refuses it, the field shows "Enter a web or email address" and nothing changes. With text selected, the selection becomes the link. With an empty selection inside a link, that whole link is updated (`extendMarkRange('link')`). With an empty selection elsewhere, the address is inserted as linked text **(call)**.
- **Remove link** appears only inside a link and runs `unsetLink` over the whole link.
- Enter applies; Escape closes and returns focus to the editor.

### Preset colors on the page

`ContentEditor.css` gains one rule per preset name, generated from the eight names and kept in the same order:

```css
.content-editor [data-text-color='red'] {
  color: var(--co-text-red);
}
.content-editor mark[data-highlight-color='red'] {
  background-color: var(--co-highlight-red);
}
.content-editor mark {
  color: inherit;
}
```

A test checks there is a text rule and a highlight rule for every name in `PRESET_COLORS`, like the existing theme test (`theme-css.test.ts`).

### Pasted black

`parseTextColor` returns `null` when the inline style's color normalizes to `#000000`. Presets (the `data-text-color` attribute) are unaffected. Highlights are unaffected. A side effect, accepted: a custom black chosen in coauthor and copied within coauthor also loses its color on paste. The custom picker still lets a user set `#000000`; choosing readable custom colors is the user's job (slice plan §3.1).

### Phones

- Below 768 px the toolbar is fixed to the bottom of the visual viewport. Its bottom offset follows the on-screen keyboard through `window.visualViewport` (`resize` and `scroll` events: `innerHeight − (offsetTop + height)`).
- It is shown while the editor or the toolbar itself has focus, and hidden otherwise, so it doesn't cover the page while reading **(call)**.
- One row, `overflow-x: auto`, with "More" as the last control. The page gets bottom padding equal to the bar's height, so the last line can scroll above it.
- `Menu` already becomes a bottom sheet on phones; the color and link popovers do too.

### Contrast check

A unit test reads both theme blocks from `theme.css` and computes WCAG contrast ratios: each `--co-text-*` against `--co-page-bg`, and the page's body text (`--co-page-color`) against each `--co-highlight-*`. Every pair must be at least 4.5:1. A value that fails is adjusted in `theme.css` in this task. Preset text on a preset highlight is not checked (it currently goes as low as 3.5:1): §3.8 sets the rules, and choosing a combination is the user's, as with custom colors **(call, after the builder check)**.

## Tests

- **`packages/editor` (Vitest):** pasted `color:#000000` (and `rgb(0, 0, 0)`, `black`) parses to no text color; other colors and presets are unchanged; `unsetTextColor` removes the color and drops an empty `textStyle` mark.
- **Toolbar (Vitest + React Testing Library):** each button applies its format and reflects it in `aria-pressed` or the style name; the toolbar is absent when the screen can't edit (viewer, commenter, outdated, locked); keyboard movement in the toolbar.
- **Color picker:** a swatch sets `preset:<name>`; None unsets; Custom applies `#rrggbb` once, on Apply, and Cancel changes nothing; the current color is checked; an unknown preset checks nothing.
- **Link popover:** apply to a selection, a bare email becoming `mailto:`, edit an existing link, insert with an empty selection, adding `https://`, refusing a `javascript:` address, Remove link.
- **Phone layout:** at a phone width the toolbar renders in its bottom variant, shown only while the editor has focus.
- **CSS:** a preset rule for every name; the contrast test above.
- **Playwright** **(call)**: one flow. Select text, make it bold and red from the toolbar, reload, and the formatting is still there. A second run at Playwright's mobile viewport finds the toolbar at the bottom while editing.

No two-`Y.Doc` convergence test: the task adds no new Yjs behavior; it only calls existing commands.

## Left to the builder

- Icons (Lucide), within §3.7's sizes.
- File and component names, and how the color and link popovers are positioned (top layer as in `Menu`, or otherwise), as long as they behave as above.
- The `visualViewport` details on iOS and Android, as long as the bar sits above the keyboard.
- Exact swatch sizes inside the 44 px target rule.
- Which control the toolbar's roving focus starts on.
