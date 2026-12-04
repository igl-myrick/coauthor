# Content Schema Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create `packages/editor` with the V1 content schema: one list of Tiptap extensions and the ProseMirror schema built from it, shared by `apps/web` and `apps/server`, including preset and custom text and highlight colors.

**Architecture:** A pure-TypeScript internal package with no DOM access at import time, so the server can load the schema. Color handling is a small pure module (`colors.ts`) that every parse, render and command goes through; the two color extensions only wire it into Tiptap. Tests run in Node without a DOM: attribute parse/render functions get minimal element stand-ins, and Yjs convergence uses `@tiptap/y-tiptap`'s conversion helpers.

**Tech Stack:** Tiptap 3 (`@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-list`, `@tiptap/extension-text-style`, `@tiptap/extension-highlight`), `@tiptap/y-tiptap`, `yjs`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` §3.1 (task 1.1), building on `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` §7.1 and `CLAUDE.md` "Collaboration rules".

## Global Constraints

- Work on branch `feat/content-schema`, created from `main`. Never commit to `main` or touch `production`.
- Install only these runtime dependencies in `packages/editor`, pinned exactly, at the latest version pnpm's 7-day `minimumReleaseAge` allows (every `@tiptap/*` package at the same version; `3.35.1` on 2026-12-04): `@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-list`, `@tiptap/extension-text-style`, `@tiptap/extension-highlight`, `@tiptap/y-tiptap`, `yjs`, `y-protocols` (a peer of `@tiptap/y-tiptap`). Nothing else, including no DOM library for tests. The maintainer approves this list by approving this plan.
- Follow the "Adding a package" recipe (`docs/superpowers/plans/2026-12-01-monorepo-skeleton.md`, Task 3): name `@coauthor/editor`, `exports { ".": "./src/index.ts" }`, scripts `typecheck` and `test`, `tsconfig.json` extending the base with `"lib": ["ES2023", "DOM"]` (Tiptap's types reference DOM types), and at least one real test before the first commit.
- Nothing in the package touches `document`, `window` or other DOM globals at import time; `apps/server` imports it in Node.
- Schema contents, verbatim from the slice plan §3.1:
  - **Text:** paragraph, headings H1–H3, bold, italic, underline, strikethrough, inline code, link, hard break.
  - **Blocks:** bulleted list, numbered list, checklist (task list), blockquote, code block, horizontal rule.
  - **Colors:** text color and highlight, with the same attribute shape.
- A stored color is exactly `preset:<name>` or `#rrggbb` (lowercase hex). The eight preset names, in this order: `red`, `orange`, `yellow`, `green`, `blue`, `purple`, `pink`, `gray`.
- A `preset:` name the client does not know renders as no color (no inline style) and is preserved, never rewritten.
- Pasted or imported colors in a supported CSS form are normalized to `#rrggbb` and become custom colors.
- Links allow only `http:`, `https:`, `mailto:`, or no scheme (which gets `https:`), matching `CLAUDE.md`'s rule for opening links.
- No tables, no images, no other nodes or marks.
- Node and mark names are Tiptap's defaults (`heading`, `bulletList`, `taskItem`, `textStyle`, `highlight`, …), so Tiptap tooling and V2's `.docx` mapping keep working.
- At the end, `pnpm typecheck && pnpm lint && pnpm test` passes and `pnpm format:check` is clean.

## Review Focus

1. **A color pasted in an unexpected CSS form** (`RED`, `#ABC`, `rgb(255 0 0 / 50%)`, `transparent`, `inherit`, `var(--x)`, `oklch(…)` from a modern website, an out-of-sRGB `oklch`, `color(display-p3 …)`). Expected: a valid `#rrggbb` or no color, never a raw CSS string in the document. Tasks 1 and 2's `normalizeCssColor` tests.
2. **A document from a newer client using `preset:teal`.** Expected: an older client renders no color and keeps the value through parse, render and Yjs. Tests in Tasks 1, 3 and 5.
3. **A pasted `javascript:` (or `data:`, `file:`, `vbscript:`) link, in mixed case or with leading spaces.** Expected: refused. Task 4's `isAllowedLinkUri` tests.
4. **Someone later renames or drops a node, mark or attribute.** Expected: a test fails and points at the backward-compatibility rule. Task 4's schema inventory test.
5. **A command called with an invalid color** (`'red'`, `'#12345'`, `'preset:Red'`). Expected: nothing is stored and the command returns `false`. Task 3's command tests.

---

### Task 1: Package and color values

**Files:**

- Create: `packages/editor/package.json`, `packages/editor/tsconfig.json`, `packages/editor/src/index.ts`
- Create: `packages/editor/src/colors.ts`, `packages/editor/src/css-named-colors.ts`
- Test: `packages/editor/src/colors.test.ts`

**Interfaces:**

- Produces (from `colors.ts`, re-exported by `index.ts`):
  - `PRESET_COLORS: readonly ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'gray']`
  - `type PresetColor = (typeof PRESET_COLORS)[number]`
  - ``type StoredColor = `preset:${string}` | `#${string}` ``
  - `type ParsedColor = { kind: 'preset'; name: string; known: boolean } | { kind: 'custom'; hex: string }`
  - `parseStoredColor(value: unknown): ParsedColor | null`, accepting only `/^preset:[a-z]+$/` and `/^#[0-9a-f]{6}$/`.
  - `normalizeCssColor(css: string): string | null`, returning `#rrggbb` or `null`.
  - `toStoredColor(value: string): StoredColor | null`: returns the value if it is already a valid stored color, otherwise `null`. Commands use it.
- `css-named-colors.ts` exports `CSS_NAMED_COLORS: Readonly<Record<string, string>>`: the 148 CSS Color Level 4 named colors (lowercase name → `#rrggbb`), without `transparent`. Internal; not re-exported.

- [ ] **Step 1: Write the package files and install.** Follow the recipe in Global Constraints, add the dependencies, and run `pnpm install` at the root.

Expected: `pnpm-lock.yaml` gains exactly the Global Constraints packages, with no release-age or peer-dependency errors.

- [ ] **Step 2: Write the failing tests** in `colors.test.ts`:

```ts
describe('parseStoredColor', () => {
  it('reads presets, known and unknown', () => {
    expect(parseStoredColor('preset:red')).toEqual({ kind: 'preset', name: 'red', known: true });
    expect(parseStoredColor('preset:teal')).toEqual({ kind: 'preset', name: 'teal', known: false });
  });
  it('reads lowercase six-digit hex', () => {
    expect(parseStoredColor('#1a2b3c')).toEqual({ kind: 'custom', hex: '#1a2b3c' });
  });
  it.each([
    'red',
    'preset:',
    'preset:Red',
    'preset:red ',
    '#1A2B3C',
    '#abc',
    '#1a2b3c4d',
    '',
    null,
    42,
  ])('rejects %j', (v) => expect(parseStoredColor(v)).toBeNull());
});

describe('normalizeCssColor', () => {
  it.each([
    ['#ABC', '#aabbcc'],
    ['#A1B2C3', '#a1b2c3'],
    ['#a1b2c380', '#a1b2c3'],
    ['  red ', '#ff0000'],
    ['RebeccaPurple', '#663399'],
    ['rgb(255, 0, 0)', '#ff0000'],
    ['rgba(0,128,0,0.5)', '#008000'],
    ['rgb(255 0 0 / 50%)', '#ff0000'],
    ['rgb(100%, 0%, 0%)', '#ff0000'],
    ['rgb(300, -5, 0)', '#ff0000'],
  ])('%s → %s', (input, out) => expect(normalizeCssColor(input)).toBe(out));

  it.each([
    'transparent',
    'inherit',
    'initial',
    'unset',
    'currentcolor',
    'var(--x)',
    'color(display-p3 1 0 0)',
    'rgba(0,0,0,0)',
    '#a1b2c300',
    '#12',
    'notacolor',
    '',
  ])('drops %s', (input) => expect(normalizeCssColor(input)).toBeNull());
});

describe('toStoredColor', () => {
  it('accepts stored forms only', () => {
    expect(toStoredColor('preset:blue')).toBe('preset:blue');
    expect(toStoredColor('#00ff00')).toBe('#00ff00');
    expect(toStoredColor('blue')).toBeNull();
    expect(toStoredColor('#00FF00')).toBeNull();
  });
});
```

- [ ] **Step 3: Run to verify they fail**

Run: `pnpm --filter @coauthor/editor test`
Expected: FAIL; the functions are not defined.

- [ ] **Step 4: Implement `colors.ts` and `css-named-colors.ts`.** `normalizeCssColor` trims and lowercases, then tries in order: hex with 3, 4, 6 or 8 digits (alpha 0 → `null`, any other alpha dropped); `rgb()`/`rgba()` in comma or space syntax, with numbers or percentages, clamped to 0–255 (alpha 0 → `null`); the named table. Anything else returns `null`; Task 2 adds the newer color functions. `color(…)` color spaces such as `display-p3` stay unsupported (maintainer, 2026-12-04).

- [ ] **Step 5: Run to verify they pass**

Run: `pnpm --filter @coauthor/editor test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/editor pnpm-lock.yaml
git commit -m "feat(editor): add the editor package with stored color values"
```

---

### Task 2: Newer CSS color functions

**Files:**

- Create: `packages/editor/src/css-color-functions.ts`
- Modify: `packages/editor/src/colors.ts` (`normalizeCssColor` tries the new parser after `rgb()` and before the named table)
- Test: `packages/editor/src/css-color-functions.test.ts`

**Interfaces:**

- Consumes: nothing from Task 1 beyond being called by `normalizeCssColor`.
- Produces (internal, not re-exported): `parseColorFunction(css: string): [r: number, g: number, b: number] | null`, taking an already trimmed and lowercased string and returning sRGB channels clamped to 0–1, or `null`. It handles `hsl()`/`hsla()`, `hwb()`, `lab()`, `lch()`, `oklab()` and `oklch()`, in modern space syntax with an optional `/ alpha`, and also the legacy comma syntax for `hsl()`/`hsla()`. Alpha 0 returns `null`; any other alpha is dropped. `normalizeCssColor` rounds `channel * 255` to hex.

The conversions follow CSS Color Level 4 §§ 7, 8, 9 and the spec's sample code (§ 18), with these exact choices:

- **Hue units:** a bare number is degrees; `deg`, `rad`, `grad` and `turn` are accepted. Hue wraps modulo 360.
- **Percentages:** `hsl`/`hwb` saturation, lightness, whiteness and blackness are percentages (0–100%). For `lab`/`lch`, `L` accepts a number (0–100) or a percentage (100% = 100); `a`/`b` percentages map 100% to 125, `C` percentages map 100% to 150. For `oklab`/`oklch`, `L` accepts a number (0–1) or a percentage (100% = 1); `a`/`b` percentages map 100% to 0.4, `C` percentages map 100% to 0.4.
- **`none`** for any component counts as 0.
- **`hwb`:** when whiteness + blackness ≥ 1, the result is the gray `w / (w + b)`.
- **`lab`/`lch`** are CIE Lab with a D50 white point: convert to XYZ D50, adapt to D65 with the spec's Bradford matrix, then to linear sRGB, then gamma-encode.
- **`oklab`/`oklch`:** the spec's OKLab → LMS → linear sRGB matrices, then gamma-encode.
- **Out-of-gamut colors are clamped per channel** to 0–1 after gamma encoding, not gamut-mapped. The CSS gamut-mapping search isn't worth its cost for text and highlight colors.

- [ ] **Step 1: Write the failing tests** in `css-color-functions.test.ts`. A helper `expectHexNear(actual: string | null, expected: string)` asserts every channel is within ±1 of the expected value, since rounding may differ by one step:

```ts
it.each([
  ['hsl(0 100% 50%)', '#ff0000'],
  ['hsl(120, 100%, 25%)', '#008000'],
  ['hsl(210deg 50% 40%)', '#336699'],
  ['hsl(0.5turn 100% 50%)', '#00ffff'],
  ['HSLA(240 100% 50% / 0.5)', '#0000ff'],
  ['hwb(120 20% 30%)', '#33b333'],
  ['hwb(0 60% 60%)', '#808080'],
  ['oklab(0.628 0.2249 0.1258)', '#ff0000'],
  ['oklch(62.8% 0.2577 29.23)', '#ff0000'],
  ['oklch(0.7 0.4 150)', '#00d600'], // outside sRGB: clamped
  ['lab(54.29 80.8 69.89)', '#ff0000'],
  ['lch(54.29 106.84 40.85)', '#ff0000'],
  ['lab(100 0 0)', '#ffffff'],
  ['oklch(0.5 none 0)', '#636363'],
])('%s → %s', (input, out) => expectHexNear(normalizeCssColor(input), out));

it.each([
  'hsl(0 100% 50% / 0)',
  'oklch(0.5 0.1)',
  'lab(50 20)',
  'hsl(red 100% 50%)',
  'color(display-p3 1 0 0)',
  'oklch(0.5 0.1 30 / )',
])('drops %s', (input) => expect(normalizeCssColor(input)).toBeNull());
```

The expected values were computed from the spec's formulas; `oklch(0.5 none 0)` is the mid gray `oklab(0.5 0 0)`. If an implementation following the bullets above lands outside ±1 on one of them, check the matrix constants against the spec before changing the expectation.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @coauthor/editor test`
Expected: the new conversion tests FAIL (each returns `null`); the drop tests already pass.

- [ ] **Step 3: Implement `parseColorFunction`** in `css-color-functions.ts` per the bullets above, and call it from `normalizeCssColor`. It is pure arithmetic with no dependency. Copy the matrix constants from the spec's sample code, with a comment naming the section they came from.

- [ ] **Step 4: Run to verify they pass**

Run: `pnpm --filter @coauthor/editor test`
Expected: PASS, including Task 1's tests.

- [ ] **Step 5: Commit**

```bash
git add packages/editor/src
git commit -m "feat(editor): normalize hsl, hwb, lab, lch, oklab and oklch colors to hex"
```

---

### Task 3: Text color and highlight color extensions

**Files:**

- Create: `packages/editor/src/text-color.ts`, `packages/editor/src/highlight-color.ts`
- Test: `packages/editor/src/color-attributes.test.ts`

**Interfaces:**

- Consumes: `parseStoredColor`, `normalizeCssColor`, `toStoredColor`, `StoredColor` (Tasks 1–2).
- Produces:
  - `type ColorElement = Pick<HTMLElement, 'getAttribute'> & { style: Pick<CSSStyleDeclaration, 'color' | 'backgroundColor'> }`: the minimal element the parsers read, so tests can pass plain objects.
  - `parseTextColor(el: ColorElement): StoredColor | null`: reads `data-text-color` (if it matches `/^[a-z]+$/`, returns `preset:<value>`), otherwise `style.color` through `normalizeCssColor`.
  - `renderTextColor(color: unknown): Record<string, string>`: a preset, known or not, gives `{ 'data-text-color': name }`; a custom color gives `{ style: 'color: #rrggbb' }`; anything else gives `{}`.
  - `parseHighlightColor` and `renderHighlightColor`: the same, with `data-highlight-color` and `background-color`.
  - `TextColor`: a Tiptap `Extension` adding a global `color` attribute (default `null`) to the `textStyle` mark through the two text functions, with commands `setTextColor(color: string)` and `unsetTextColor()`.
  - `HighlightColor`: `Highlight` from `@tiptap/extension-highlight`, extended so its `color` attribute (default `null`) uses the highlight functions, plus a command `setHighlightColor(color: string)`. The base `unsetHighlight` and plain `toggleHighlight` stay.
  - Both `set…Color` commands call `toStoredColor` first and return `false`, changing nothing, when it returns `null`.
  - The new commands are declared on `@tiptap/core`'s `Commands` interface, so they type-check in `apps/web`.

Rendering presets as data attributes, not inline styles, is what makes an unknown preset render as no color: `apps/web` styles only the presets it knows, with values chosen in task 1.9.

- [ ] **Step 1: Write the failing tests** in `color-attributes.test.ts`, with a helper `el(attrs: Record<string, string>, style: Partial<{ color: string; backgroundColor: string }>)` that builds a `ColorElement`:

```ts
it('reads a preset from its data attribute before any style', () => {
  expect(parseTextColor(el({ 'data-text-color': 'red' }, { color: 'blue' }))).toBe('preset:red');
});
it('keeps an unknown preset', () => {
  expect(parseTextColor(el({ 'data-text-color': 'teal' }, {}))).toBe('preset:teal');
});
it('normalizes a pasted inline color to hex', () => {
  expect(parseTextColor(el({}, { color: 'rgb(0, 0, 255)' }))).toBe('#0000ff');
});
it('ignores a malformed data attribute and unusable styles', () => {
  expect(parseTextColor(el({ 'data-text-color': 'Red!' }, {}))).toBeNull();
  expect(parseTextColor(el({}, { color: 'inherit' }))).toBeNull();
});
it('renders presets as data attributes and custom colors as styles', () => {
  expect(renderTextColor('preset:red')).toEqual({ 'data-text-color': 'red' });
  expect(renderTextColor('preset:teal')).toEqual({ 'data-text-color': 'teal' });
  expect(renderTextColor('#0000ff')).toEqual({ style: 'color: #0000ff' });
  expect(renderTextColor('javascript:alert(1)')).toEqual({});
  expect(renderTextColor(null)).toEqual({});
});
it('does the same for highlights, with background-color', () => {
  expect(parseHighlightColor(el({ 'data-highlight-color': 'yellow' }, {}))).toBe('preset:yellow');
  expect(parseHighlightColor(el({}, { backgroundColor: '#FF0' }))).toBe('#ffff00');
  expect(renderHighlightColor('#ffff00')).toEqual({ style: 'background-color: #ffff00' });
});
```

Add one test per extension that its `set…Color` command refuses invalid input. Build the command from the extension's `addCommands` with a stub context `{ commands: { setMark: vi.fn(() => true) } }`. Called with `'red'`, `'#12345'` or `'preset:Red'`, it returns `false` and `setMark` is never called. Called with `'preset:red'`, it returns `true` and `setMark` receives `{ color: 'preset:red' }`.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @coauthor/editor test`
Expected: FAIL; the modules are not defined.

- [ ] **Step 3: Implement `text-color.ts` and `highlight-color.ts`.** `TextColor` uses `addGlobalAttributes` with `types: ['textStyle']`. `unsetTextColor` sets the attribute to `null`, then runs `removeEmptyTextStyle`. Neither file imports anything DOM-only.

- [ ] **Step 4: Run to verify they pass**

Run: `pnpm --filter @coauthor/editor test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/editor/src
git commit -m "feat(editor): text and highlight colors with presets and custom hex"
```

---

### Task 4: The content extensions and schema

**Files:**

- Create: `packages/editor/src/links.ts`, `packages/editor/src/content-extensions.ts`, `packages/editor/src/test-fixtures.ts`
- Modify: `packages/editor/src/index.ts`
- Test: `packages/editor/src/links.test.ts`, `packages/editor/src/schema.test.ts`

**Interfaces:**

- Consumes: `TextColor`, `HighlightColor` (Task 3).
- Produces (re-exported from `index.ts`, except the fixture):
  - `isAllowedLinkUri(url: string): boolean`
  - `contentExtensions: Extensions` (type from `@tiptap/core`), in this order:
    - `StarterKit` configured with `heading: { levels: [1, 2, 3] }`, `undoRedo: false` (Yjs undo replaces it in task 2.3), and `link: { openOnClick: false, autolink: true, defaultProtocol: 'https', isAllowedUri: (url, ctx) => ctx.defaultValidate(url) && isAllowedLinkUri(url) }`;
    - `TaskList`, then `TaskItem.configure({ nested: true })`, from `@tiptap/extension-list`;
    - `TextStyle` from `@tiptap/extension-text-style`;
    - `TextColor`, `HighlightColor`.
  - `contentSchema: Schema`, built with `getSchema(contentExtensions)`.
  - `CONTENT_FIELD = 'default'`: the name of the `Y.XmlFragment` holding the content. The Collaboration extension (task 2.3) and every server-side conversion use it.
  - `EVERY_FEATURE_DOC` (in `test-fixtures.ts`, not exported from the package): ProseMirror JSON using every node and mark, a `textStyle` with `preset:red`, one with `#123456`, one with `preset:teal`, and a highlight with and without a color. Task 5 reuses it.

- [ ] **Step 1: Write the failing link tests** in `links.test.ts`:

```ts
it.each([
  'https://a.example',
  'http://a.example',
  'mailto:x@a.example',
  'a.example/path',
  'HTTPS://A.EXAMPLE',
])('allows %s', (u) => expect(isAllowedLinkUri(u)).toBe(true));
it.each([
  'javascript:alert(1)',
  '  JavaScript:alert(1)',
  'data:text/html,x',
  'file:///etc/passwd',
  'vbscript:x',
  'ftp://a.example',
])('refuses %s', (u) => expect(isAllowedLinkUri(u)).toBe(false));
```

- [ ] **Step 2: Write the failing schema tests** in `schema.test.ts`. They pin the inventory, so a rename or removal fails loudly:

```ts
// Backward compatibility (CLAUDE.md "Collaboration rules"): adding nodes, marks or optional
// attributes is fine; renaming or removing any of these needs an approved migration plan.
// Change this test only to add.
it('has exactly the V1 nodes', () => {
  expect(Object.keys(contentSchema.nodes).sort()).toEqual([
    'blockquote',
    'bulletList',
    'codeBlock',
    'doc',
    'hardBreak',
    'heading',
    'horizontalRule',
    'listItem',
    'orderedList',
    'paragraph',
    'taskItem',
    'taskList',
    'text',
  ]);
});
it('has exactly the V1 marks', () => {
  expect(Object.keys(contentSchema.marks).sort()).toEqual([
    'bold',
    'code',
    'highlight',
    'italic',
    'link',
    'strike',
    'textStyle',
    'underline',
  ]);
});
it('gives textStyle and highlight a color that defaults to null', () => {
  expect(contentSchema.marks.textStyle?.spec.attrs?.color?.default).toBeNull();
  expect(contentSchema.marks.highlight?.spec.attrs?.color?.default).toBeNull();
});
it('accepts a document using every node, mark and color kind', () => {
  expect(() => contentSchema.nodeFromJSON(EVERY_FEATURE_DOC).check()).not.toThrow();
});
it('offers headings 1 to 3 only', () => {
  // ProseMirror's check() does not validate attribute values, so assert the configured option.
  // Read the `heading` extension's options from inside the configured StarterKit.
  expect(headingLevels(contentExtensions)).toEqual([1, 2, 3]);
});
```

`headingLevels` is a small test-local helper that finds the `heading` extension's `options.levels`. Pasted `<h4>`–`<h6>` therefore parse as paragraphs.

- [ ] **Step 3: Run to verify they fail**

Run: `pnpm --filter @coauthor/editor test`
Expected: FAIL; the modules are not defined.

- [ ] **Step 4: Implement `links.ts`, `content-extensions.ts` and `test-fixtures.ts`.** `isAllowedLinkUri` trims, then: if the URL has a scheme (`/^[a-z][a-z0-9+.-]*:/i`), allows only `http`, `https` and `mailto`, case-insensitively; with no scheme, allows it. Update `index.ts` to export the public names from every module.

- [ ] **Step 5: Run to verify they pass**

Run: `pnpm --filter @coauthor/editor test`
Expected: PASS. Vitest runs in its default `node` environment, so a DOM access at import time would already have failed `schema.test.ts`.

- [ ] **Step 6: Commit**

```bash
git add packages/editor/src
git commit -m "feat(editor): the shared V1 content schema"
```

---

### Task 5: Yjs convergence

**Files:**

- Test: `packages/editor/src/convergence.test.ts`

**Interfaces:**

- Consumes: `contentSchema`, `CONTENT_FIELD`, `EVERY_FEATURE_DOC` (Task 4); `prosemirrorJSONToYDoc` and `yXmlFragmentToProsemirrorJSON` from `@tiptap/y-tiptap`.
- Produces: nothing new. This is `CLAUDE.md`'s required test for Yjs/Tiptap behavior.

- [ ] **Step 1: Write the tests.** A helper `pm(doc: Y.Doc)` returns `contentSchema.nodeFromJSON(yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD)))` after calling `.check()` on it.

1. **Round trip:** `pm(prosemirrorJSONToYDoc(contentSchema, EVERY_FEATURE_DOC, CONTENT_FIELD)).toJSON()` equals `EVERY_FEATURE_DOC`. Every node, mark and color value, `preset:teal` included, survives Yjs encoding unchanged.
2. **Concurrent marks and text converge in either order:** start two `Y.Doc`s from the same state (apply A's full update to B). On A, format a range of the first paragraph's `Y.XmlText` with `{ textStyle: { color: 'preset:red' } }`. On B, insert text inside that range and format an overlapping range with `{ highlight: { color: '#ffff00' } }`. Take each side's update with `Y.encodeStateAsUpdate`, and apply them to two fresh replicas in opposite orders. Assert both replicas' `pm()` JSON is equal, and that the inserted text and both marks are present.
3. **Concurrent block edits converge in either order:** A wraps the first paragraph in a bullet list while B appends a paragraph after it. Apply in both orders; assert equal JSON, and that `.check()` passes for both.

The schema already exists, so these should pass as written. If one fails, the fix belongs in the schema or extension config (Tasks 3–4), not in the test.

- [ ] **Step 2: Run them**

Run: `pnpm --filter @coauthor/editor test`
Expected: PASS. A failure in test 1 means an attribute is not declared on its mark, so the Yjs conversion drops it.

- [ ] **Step 3: Commit**

```bash
git add packages/editor/src/convergence.test.ts
git commit -m "test(editor): content converges under concurrent Yjs edits"
```

---

### Task 6: Definition of done

- [ ] **Step 1: Run the full checks from the worktree root**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`
Expected: everything passes, with no new ESLint warnings. `pnpm test` includes `packages/db-tests`, which needs `pnpm supabase start` (Docker running). This task changes no migrations, so no `db reset` is needed.

- [ ] **Step 2: Report** what was built, the files changed, the tests added, and that there is no migration to push. Tell the maintainer this is the first content schema (slice plan §3.1), so its backward-compatibility rules start now.
