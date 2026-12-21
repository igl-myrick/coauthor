# Import and export (4.12) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import an HTML file (a Google Docs web page export or coauthor's own export) as a new document; export a document as standalone HTML or print it; show right-to-left blocks correctly everywhere.

**Architecture:** One interchange module in `packages/editor` (`@coauthor/editor/interchange`) converts both ways over inert `DOMParser` documents: `exportHtml`, `exportFileName`, `decodeHtmlFile`, `importHtml` (with a Google Docs cleanup pass). Direction is display-only: an editor decoration adds `dir="auto"` to blocks, and export writes the same. `apps/web` adds Export and Print to the document's "⋯" menu, a print stylesheet, an Import button that writes through `createDocument(db, { title, content })`, and an `import-incomplete` banner.

**Tech Stack:** TypeScript, Tiptap 3 (`generateHTML`, `generateJSON` from `@tiptap/core`), ProseMirror decorations, `@tiptap/y-tiptap`, Yjs, `TextDecoder`, `Intl.Segmenter`, React, Zustand, Vitest (+ `jsdom`), React Testing Library, `fake-indexeddb`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-import-export-design.md`

## Global Constraints

- No migration, no content schema change, no new Dexie version, no server change. The one dependency: `jsdom` `31.0.1` as a dev dependency of `packages/editor` (approved, maintainer 2026-12-21).
- All parsing uses `new DOMParser().parseFromString(…, 'text/html')`; never `innerHTML` on the live document. Text is escaped by the DOM serializer, never by string concatenation.
- Direction is never stored: no `dir` in the schema or the `Y.Doc`. Imported `dir` attributes and `direction` / `text-align` styles are dropped.
- Bidi controls U+202A–U+202E, U+2066–U+2069 and marks U+200E, U+200F pass through both ways unchanged.
- Preset colors export as their **light** hex values; the `data-text-color` / `data-highlight-color` attribute stays.
- Titles go through `limitTitle` from `@coauthor/shared`.
- Export is available whatever `allowCopies` says.
- Copy, exactly: "Export as HTML", "Print or save as PDF", "Update the app to export", "Update the app to print", "Import", "Importing…", "Choose an .html file", "That file is too large to import.", "Couldn't import on this device.", "Some content wasn't imported: {kinds}." with kinds from `images`, `tables`, `checklists` in that order, joined with ", ".
- Import file limit: 10 MB (`10 * 1024 * 1024` bytes).
- ply only, per `PLY.md`; custom CSS uses theme properties and logical properties only.
- Branch `feat/import-export` (exists, holds the design commit). Done = `pnpm typecheck && pnpm lint && pnpm test`, and `pnpm test:e2e` for Task 8.
- DOM tests in `packages/editor` start with `// @vitest-environment jsdom`.

## Review Focus

1. **A title or text that looks like markup** (`</title><script>alert(1)</script>`, `&amp;`, `"`) → shown as the same text after export and after re-import, never run or decoded twice. Pinned in Task 2 (`escapes markup-like title and text`) and Task 5 (`round-trips markup-like text`).
2. **An exported document re-imported** → same content, same title, and the title not added to the body. Pinned in Task 5 (`round-trips every feature`).
3. **An HTML file in windows-1256 with Arabic text** → Arabic, not mojibake. Pinned in Task 4 (`decodes windows-1256 from meta charset`).
4. **An Arabic list item in the editor** → bullet and indentation on the right. Pinned in Task 1 (`list items carry dir auto`) and the CSS assertion in Task 1.
5. **Import pressed twice quickly, or with a file that fails to write** → at most one document, and none on failure. Pinned in Task 7 (`a second import while one runs does nothing`, `a failed write creates nothing`).

---

### Task 1: Direction in the editor

**Files:**

- Create: `packages/editor/src/block-direction.ts`
- Modify: `packages/editor/src/editor-extensions.ts` (add `BlockDirection` after `ReadOnlySelection`), `packages/editor/src/index.ts` (export it)
- Modify: `apps/web/src/editor/ContentEditor.css` (list indentation follows each item)
- Test: `apps/web/src/editor/block-direction.test.tsx`, `apps/web/src/editor/content-css.test.ts`

**Interfaces:**

- Produces: `BLOCK_DIRECTION_TYPES = ['paragraph', 'heading', 'listItem', 'taskItem', 'blockquote', 'codeBlock'] as const` and `BlockDirection: Extension` from `packages/editor/src/block-direction.ts`. Task 2 uses `BLOCK_DIRECTION_TYPES`' matching HTML tags.

- [ ] **Step 1: Write the failing tests** in `block-direction.test.tsx`, mounting an editor with `editorExtensions(doc)` as `ContentEditor.test.tsx` does:
  - `every block carries dir auto`: content with a paragraph, an H2, a bulleted list, a task list, a blockquote and a code block → every rendered `p, h2, li, blockquote, pre` has `dir="auto"`.
  - `list items carry dir auto`: an Arabic bullet item (`عنصر`) renders `<li dir="auto">`.
  - `stores no direction`: after rendering, `JSON.stringify(yXmlFragmentToProsemirrorJSON(doc.getXmlFragment('default')))` contains no `"dir"`.
  - In `content-css.test.ts`, `list indentation follows each item`: the `ul, ol` rule has `padding-inline-start: 0` and an `li` rule under `ul, ol` has `margin-inline-start: 1.5em` (task lists keep 0).
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- block-direction content-css` → FAIL.
- [ ] **Step 3: Implement `BlockDirection`**: a Tiptap `Extension` whose ProseMirror plugin returns `DecorationSet` of `Decoration.node(pos, pos + node.nodeSize, { dir: 'auto' })` for each node whose type name is in `BLOCK_DIRECTION_TYPES`, recomputed on `docChanged` (map the old set otherwise). Doc comment: display only, not a schema attribute (design, "Direction in the editor"). Move list indentation from `ul, ol` to their `li` in `ContentEditor.css`.
- [ ] **Step 4: Run** the same command → PASS; then `pnpm --filter @coauthor/editor test` → PASS (schema tests unchanged).
- [ ] **Step 5: Commit** `feat(editor, web): blocks take their direction from their text`.

### Task 2: Export as HTML (module)

**Files:**

- Modify: `packages/editor/package.json` (`devDependencies`: `"jsdom": "31.0.1"`; `exports`: `"./interchange": "./src/interchange/index.ts"`), then `pnpm install`
- Modify: `packages/editor/src/colors.ts` (light hex values)
- Create: `packages/editor/src/interchange/index.ts`, `packages/editor/src/interchange/export-html.ts`
- Test: `packages/editor/src/interchange/export-html.test.ts`, `apps/web/src/editor/preset-light-hex.test.ts`

**Interfaces:**

- Consumes: `BLOCK_DIRECTION_TYPES` (Task 1), `contentExtensions`, `CONTENT_FIELD`, `PRESET_COLORS`.
- Produces:
  - `PRESET_LIGHT_HEX: { readonly text: Readonly<Record<PresetColor, string>>; readonly highlight: Readonly<Record<PresetColor, string>> }` in `colors.ts`, with the `coauthor-light` values from `apps/web/src/theme/theme.css` (text red `#c62828` … gray `#5f6368`; highlight red `#ffd6d1` … gray `#e6e7ea`).
  - `exportHtml(doc: Y.Doc, title: string): string`: `title` is the display title (the caller passes `displayTitle(title)`).
  - `exportFileName(title: string): string`.
  - `COAUTHOR_GENERATOR = 'coauthor'` and `TITLE_ATTRIBUTE = 'data-coauthor-title'`, used by Task 5.
  - `index.ts` re-exports everything public from the interchange files.

- [ ] **Step 1: Write the failing tests** in `export-html.test.ts` (build docs with `prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD)`; parse the output with `DOMParser`):
  - `writes a standalone file`: starts with `<!doctype html>`; has `meta[charset="utf-8"]`, `meta[name="generator"][content="coauthor"]`, `<title>` = the title, `h1[data-coauthor-title][dir="auto"]` = the title, then `main` holding the content; no `link`, `script`, `img` or `url(` anywhere.
  - `puts dir auto on every block`: every `main p, main h1, main h2, main h3, main li, main blockquote, main pre` has `dir="auto"`.
  - `writes presets in their light values`: a `preset:red` text color → `span[data-text-color="red"]` with `style` containing `color: #c62828`; a `preset:yellow` highlight → `mark[data-highlight-color="yellow"]` with `background-color: #fff1a8`; a custom `#123456` stays `color: #123456`.
  - `escapes markup-like title and text`: title `</title><script>alert(1)</script>` and a paragraph `<b>&amp;"x"</b>` → the parsed `<title>`, heading and paragraph `textContent` equal the input strings, and `doc.querySelectorAll('script').length === 0`.
  - `keeps bidi controls`: text `a\u202Eb\u2067c\u200F` comes out in the paragraph's `textContent` unchanged.
  - `exportFileName`: `'a/b:c*?"<>|d'` → `'a-b-c------d.html'` (each invalid character and control character becomes `-`); `'  '` → `'Untitled document.html'`; 300 × `'👩‍👩‍👧'` → at most 100 graphemes before `.html`, none split.
  - In `apps/web/src/editor/preset-light-hex.test.ts`, `matches the light theme`: for each preset, the `--co-text-{name}` / `--co-highlight-{name}` value in theme.css's second `[data-theme='coauthor-light']` block (the one holding the color tokens) equals `PRESET_LIGHT_HEX`. Read the CSS the way `content-colors-css.test.ts` does.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/editor test -- export-html` and `pnpm --filter @coauthor/web test -- preset-light-hex` → FAIL.
- [ ] **Step 3: Implement.** `exportHtml`: `yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD))` → `generateHTML(json, contentExtensions)` → parse into a `DOMParser` document built from a fixed skeleton (`<!doctype html><html><head><meta charset="utf-8"><meta name="generator" content="coauthor"><title></title><style>…</style></head><body><h1 data-coauthor-title dir="auto"></h1><main></main></body></html>`). Set the title with `textContent`, move the generated content into `main`, set `dir="auto"` on the block tags, add inline light colors to preset spans and marks, and return `'<!doctype html>\n' + document.documentElement.outerHTML`. The `<style>`: readable max width, light page and dark text, checklist layout (`ul[data-type="taskList"]` with no bullets, `li` as flex), logical properties only. `exportFileName`: replace `[\\/:*?"<>|\u0000-\u001f\u007f]` with `-`, trim, empty → `Untitled document`, cut to 100 graphemes with `Intl.Segmenter`, add `.html`.
- [ ] **Step 4: Run** both commands → PASS.
- [ ] **Step 5: Commit** `feat(editor): export a document as standalone HTML`.

### Task 3: Export and Print in the document menu

**Files:**

- Create: `apps/web/src/editor/export-availability.ts`, `apps/web/src/editor/download-html.ts`, `apps/web/src/editor/print.css`
- Modify: `apps/web/src/editor/DocumentMenu.tsx`, `apps/web/src/editor/DocumentScreen.tsx` (wire it; import `print.css`)
- Test: `apps/web/src/editor/export-availability.test.ts`, `apps/web/src/editor/DocumentMenu.test.tsx`, `apps/web/src/editor/print-css.test.ts`, `apps/web/src/editor/DocumentScreen.test.tsx`

**Interfaces:**

- Consumes: `exportHtml`, `exportFileName` from `@coauthor/editor/interchange` (Task 2); `displayTitle`; `CopyAvailability`.
- Produces:
  - `type ExportAvailability = { kind: 'hidden' } | { kind: 'ready' } | { kind: 'blocked' }` and `exportAvailability(input: { loaded: boolean; refused: boolean; appOutdated: boolean; contentError: boolean }): ExportAvailability`. Hidden when not loaded or refused; blocked when outdated or content error; ready otherwise. Trash, a rejected create, offline and `allowCopies` don't matter.
  - `downloadHtml(html: string, fileName: string): void`: a `Blob` (`text/html;charset=utf-8`), an object URL, a temporary `<a download>` clicked, then the URL revoked.
  - `DocumentMenu` props gain `exportAvailability: ExportAvailability`, `onExport: () => void`, `onPrint: () => void`.

- [ ] **Step 1: Write the failing tests.**
  - `export-availability.test.ts`: one test per rule above, including `ready in Trash`, `ready offline`, `ready for a rejected create`, `hidden once refused`.
  - `DocumentMenu.test.tsx`: `shows Export and Print after Make a copy` (a `group` entry labelled "Export" holding "Export as HTML" and "Print or save as PDF"); `shows only export when Make a copy is hidden` (copy `hidden`, export `ready` → the menu renders without "Make a copy"); `renders nothing when both are hidden`; `disabled export says why` (blocked → hints "Update the app to export" and "Update the app to print"); selecting each calls `onExport` / `onPrint`.
  - `print-css.test.ts` (read the CSS as `content-css.test.ts` does): inside `@media print`, the rail, the document header's controls, the toolbar, banners, `.comment-highlight` decoration styles, the comments margin and thread cards, and presence cursors are hidden (`display: none`), and the page is white with dark text.
  - `DocumentScreen.test.tsx`: `exports the open document`: with `downloadHtml` mocked, choosing Export as HTML calls it with HTML containing the typed text and the file name `exportFileName(displayTitle(title))`; `prints`: `window.print` mocked, called once.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- export-availability DocumentMenu print-css DocumentScreen` → FAIL.
- [ ] **Step 3: Implement.** `DocumentMenu` builds its entries from both availabilities and returns `null` only when both are `hidden`. In `DocumentScreen`, `refused` is `connection.kind === 'refused'`, and `onExport` reads the lease's open content `Y.Doc` (the same one Make a copy uses). `print.css`: in print, the `coauthor-light` color properties apply to the page (reuse the light block's values through a shared selector or custom properties; don't paste the hex values a second time), and app chrome is hidden as the test lists.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(web): Export as HTML and Print in the document menu`.

### Task 4: Reading an HTML file's bytes

**Files:**

- Create: `packages/editor/src/interchange/decode-html-file.ts` (export from `interchange/index.ts`)
- Test: `packages/editor/src/interchange/decode-html-file.test.ts`

**Interfaces:**

- Produces: `decodeHtmlFile(bytes: Uint8Array): string | null`. `null` = not HTML (Task 7 shows "Choose an .html file").

- [ ] **Step 1: Write the failing tests:**
  - `decodes utf-8 by default`: `<!doctype html><p>שלום</p>` encoded as UTF-8 → the same string.
  - `a byte-order mark wins`: a UTF-8 BOM before `<meta charset="windows-1256">` → decoded as UTF-8, BOM removed. A UTF-16LE BOM with UTF-16LE bytes decodes too.
  - `decodes windows-1256 from meta charset`: the bytes of `<html><head><meta charset="windows-1256"></head><body>` + `[0xc7, 0xe1, 0xda, 0xd1, 0xc8, 0xed, 0xc9]` → body text `العربية`.
  - `reads http-equiv`: `<meta http-equiv="Content-Type" content="text/html; charset=windows-1255">` with Hebrew bytes `[0xf9, 0xec, 0xe5, 0xed]` → `שלום`.
  - `an unknown label falls back to utf-8`: `charset="nope"` → UTF-8.
  - `refuses what isn't HTML`: empty bytes, zip bytes (`PK\x03\x04…`), `plain text` → `null`. `  <!-- c -->\n<HTML>` → a string.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/editor test -- decode-html-file` → FAIL.
- [ ] **Step 3: Implement**: BOM check (UTF-8, UTF-16LE, UTF-16BE); otherwise read the first 1,024 bytes as `latin1`, find the charset with `/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i`; `new TextDecoder(label)` in `try`, falling back to `utf-8` on `RangeError`. The HTML check: after stripping leading whitespace and `<!-- … -->` comments, the text starts (case-insensitive) with `<!doctype html`, `<html` or `<head`, or a `<body` appears in the first 1,024 characters.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(editor): decode an HTML file by its declared charset`.

### Task 5: importHtml for coauthor's exports and plain HTML

**Files:**

- Create: `packages/editor/src/interchange/import-html.ts` (export from `interchange/index.ts`)
- Test: `packages/editor/src/interchange/import-html.test.ts`

**Interfaces:**

- Consumes: `COAUTHOR_GENERATOR`, `TITLE_ATTRIBUTE`, `exportHtml` (tests) from Task 2; `limitTitle` from `@coauthor/shared`.
- Produces: `type DroppedKind = 'image' | 'table' | 'checklist'`; `type ImportedHtml = { title: string; content: Y.Doc; dropped: DroppedKind[] }`; `importHtml(html: string, fileName: string): ImportedHtml`. `dropped` is in the order `image`, `table`, `checklist`, without repeats. Task 6 adds the Google pass, called from inside `importHtml` before step 6 below.

- [ ] **Step 1: Write the failing tests:**
  - `round-trips every feature`: a fixture doc with every §3.1 feature (H1–H3, all five marks, link, hard break, both lists nested, checklist with checked and unchecked items, blockquote, code block, rule, a preset text color, a custom text color, a preset highlight, a custom highlight) → `importHtml(exportHtml(doc, 'Plan'), 'x.html')` gives ProseMirror JSON equal to the source's, `title: 'Plan'`, `dropped: []`.
  - `round-trips markup-like text`: title and paragraph `</title><script>x</script> &amp; "q"` survive exactly; `round-trips direction`: Arabic, Hebrew and mixed paragraphs and list items, and the bidi controls of Task 2's test, survive exactly.
  - `round-trips a full emoji title`: a 500-code-point title of `👩‍👩‍👧` → the same title.
  - Title: `[data-coauthor-title]` text wins and is not in the content; else `<title>`; else the file name without extension (`Notes.final.html` → `Notes.final`); whitespace collapsed; a 600-character `<title>` → `limitTitle` of it; nothing → `''`.
  - `drops direction`: `<p dir="rtl" style="direction:rtl;text-align:right">مرحبا</p>` → a plain paragraph, no attribute in the JSON.
  - `reports images and tables`: `<p>a</p><img src="x.png"><table><tr><td>cell</td></tr></table>` → `dropped: ['image', 'table']`, no image in the JSON, `cell` kept as text.
  - `stays inert`: with `globalThis.fetch` and `Image` spied on, `<script>window.hit=1</script><img src=x onerror="window.hit=1"><iframe src="https://e.x"></iframe><a href="javascript:alert(1)">l</a><style>p{background:url(https://e.x/a)}</style>` → `window.hit` undefined, no fetch, no link mark with a `javascript:` href.
  - `applies the paste color rules`: `<span style="color:#000000">a</span><span style="color:rgb(255,0,0)">b</span>` → `a` has no color; `b` has `#ff0000`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/editor test -- import-html` → FAIL.
- [ ] **Step 3: Implement `importHtml`** in the design's order: parse; title (step 1); if `meta[name="generator"][content="coauthor"]` skip the Google pass (Task 6 adds the call); note `img, svg, picture` and `table`, remove `img, svg, picture`; remove `dir` attributes and `direction` / `text-align` declarations; `generateJSON(body.innerHTML, contentExtensions)` (the body's HTML from the inert document; Tiptap parses it again inertly); `prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD)`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(editor): import HTML as new content`.

### Task 6: The Google Docs pass

Needs the maintainer's Google Docs fixture (`.html`) before Step 1. If it isn't in the repo, stop and ask for it.

**Files:**

- Create: `packages/editor/src/interchange/google-docs.ts`; the fixture at `packages/editor/src/interchange/fixtures/google-docs.html` (move it there if the maintainer put it elsewhere)
- Modify: `packages/editor/src/interchange/import-html.ts` (call the pass)
- Test: `packages/editor/src/interchange/google-docs.test.ts`

**Interfaces:**

- Consumes: Task 5's `importHtml` and `DroppedKind`.
- Produces: `cleanGoogleDocs(document: Document): { checklistLost: boolean }`, mutating the parsed document. `importHtml` adds `'checklist'` to `dropped` when `checklistLost`.

- [ ] **Step 1: Read the fixture** and note how it writes each item the design lists (class styles, list levels, checklists, links, monospace, title style, image, table). Record anything that differs from the design's steps 3–6 under a new "As built" heading in the design.
- [ ] **Step 2: Write the failing tests** against the fixture through `importHtml(fixture, 'google-docs.html')`:
  - headings H1–H3 come in as headings; Title and Subtitle paragraphs as paragraphs; the title from `<title>`.
  - bold, italic, underline, strikethrough alone and combined, from class rules; monospace text as `code`; black text has no color; the red-ish text and the custom color as `#rrggbb`; highlights present.
  - the link's href is the target, not `google.com/url`.
  - the bulleted list nests three deep and the numbered list two deep (assert the JSON's nesting).
  - the checklist: task items with their checked states, **or**, if the fixture shows Google doesn't mark them, bullet items with their text and `dropped` containing `'checklist'`. Assert whichever the fixture shows.
  - the indented paragraph is a paragraph; the horizontal line is a `horizontalRule`.
  - the Arabic, Hebrew, Latin-first Arabic and mixed list text all present exactly.
  - `dropped` contains `'image'` and `'table'`; the table's cell text is present.
  - Unit tests with small hand-written HTML: `unwraps google redirects` (`https://www.google.com/url?q=https%3A%2F%2Fex.com%2Fa%3Fb%3D1&sa=D` → `https://ex.com/a?b=1`); `doesn't override inline styles` (an inline `font-weight:400` beats a class `font-weight:700`); `rebuilds list levels` (siblings `ul.lst-kix_a-0`, `ul.lst-kix_a-1`, `ul.lst-kix_a-0` → one list whose first item holds a nested list).
- [ ] **Step 3: Run** `pnpm --filter @coauthor/editor test -- google-docs` → FAIL.
- [ ] **Step 4: Implement `cleanGoogleDocs`**, per the design's steps 3–5 and its monospace rule: class rules from `<style>` (CSSOM `sheet.cssRules` when present, otherwise a parser for `.name{prop:value;…}` rules); for each element, the mapped properties from its classes as inline styles where no inline value exists; a monospace first `font-family` (Courier New, Consolas, Roboto Mono, Source Code Pro, `monospace`) wraps the element's content in `<code>`; list rebuilding by `lst-kix_<id>-<level>`; redirect unwrapping; checklists per what Step 1 found.
- [ ] **Step 5: Run** the editor tests → PASS.
- [ ] **Step 6: Commit** `feat(editor): read Google Docs web page exports` (with the fixture and the design's "As built" note).

### Task 7: The Import button, flow and banner

**Files:**

- Create: `apps/web/src/documents/import-document.ts`, `apps/web/src/documents/use-import-document.ts`, `apps/web/src/documents/ImportButton.tsx`, `apps/web/src/documents/ImportButton.css`, `apps/web/src/editor/import-incomplete.ts`
- Modify: `apps/web/src/ui-store.ts`, `apps/web/src/shell/Rail.tsx` (an `importDocument?: ReactNode` slot after `newDocument`), `apps/web/src/shell/AppShell.tsx` and `apps/web/src/shell/PhoneNavigation.tsx` (pass `<ImportButton …/>` in both rail and drawer), `apps/web/src/documents/DocumentListPage.tsx` (beside the empty state's New document), `apps/web/src/editor/DocumentBanner.tsx`, `apps/web/src/editor/DocumentScreen.tsx`
- Test: `apps/web/src/documents/import-document.test.ts`, `apps/web/src/documents/ImportButton.test.tsx`, `apps/web/src/editor/import-incomplete.test.ts`, `apps/web/src/editor/DocumentScreen.test.tsx`, `apps/web/src/ui-store.test.ts`

**Interfaces:**

- Consumes: `decodeHtmlFile` (Task 4), `importHtml`, `DroppedKind` (Task 5); `createDocument` from `@coauthor/sync`.
- Produces:
  - `class ImportError extends Error` with `message` one of the three copy strings; `importDocument(db: LocalDatabase, file: File): Promise<{ documentId: Uuid; dropped: DroppedKind[] }>`: size check (over 10 MB → "That file is too large to import."), `decodeHtmlFile(new Uint8Array(await file.arrayBuffer()))` (`null` → "Choose an .html file"), `importHtml(text, file.name)`, `createDocument(db, { title, content })` (a failure → "Couldn't import on this device."; rethrow `NotSignedInError` unchanged).
  - `useImportDocument(): { importFile: (file: File) => Promise<void>; pending: boolean; message: string | null }`, guarded like `useCreateDocument` (a UI store flag shared by every Import button), navigating to the new document and calling `setImportNotice` when `dropped` isn't empty.
  - UI store: `importNotices: Readonly<Record<Uuid, readonly DroppedKind[]>>`, `setImportNotice(id: Uuid, dropped: readonly DroppedKind[]): void`, `clearImportNotice(id: Uuid): void`, `importingDocument: boolean`, `startImportingDocument(): boolean`, `finishImportingDocument(): void`.
  - `importIncompleteText(dropped: readonly DroppedKind[]): string` in `import-incomplete.ts`.
  - `BannerKind` gains `'import-incomplete'` (Lucide `TriangleAlert`, dismissible, its words from `message`).
  - `ImportButton({ iconOnly?: boolean })`: Lucide `FileUp`, label "Import", a hidden `<input type="file" accept=".html,.htm,text/html">`, "Importing…" while pending, the error as `role="alert"` under it.

- [ ] **Step 1: Write the failing tests.**
  - `import-document.test.ts` (`fake-indexeddb`, a signed-in local database as other sync tests set it up): `creates one document with its content` (row title from `<title>`, content readable with `attachPersistence`); `refuses a non-HTML file` and `refuses a file over 10 MB` (no row, no outbox entry, the exact messages); `a failed write creates nothing` (force `createDocument` to throw → no row, "Couldn't import on this device."); `works offline` (no network involved: the outbox holds one `document.create`).
  - `import-incomplete.test.ts`: `['image']` → "Some content wasn't imported: images."; `['table','image']` → "…: images, tables."; all three → "…: images, tables, checklists."
  - `ImportButton.test.tsx`: picking a file imports and navigates; "Importing…" and `aria-disabled` while pending; `a second import while one runs does nothing`; an error shows as an alert with the exact message; the input's `accept` is `.html,.htm,text/html`.
  - `DocumentScreen.test.tsx`: with an import notice for the document, the `import-incomplete` banner shows the text; Dismiss removes it and clears the notice; no notice → no banner.
  - `ui-store.test.ts`: set, read and clear a notice; the importing guard.
  - Rail and drawer: Import renders after New document in the rail (`iconOnly` when collapsed) and in the phone drawer.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- import ImportButton DocumentScreen ui-store Rail` → FAIL.
- [ ] **Step 3: Implement** per the Interfaces above. The button layout reuses `NewDocumentButton`'s wrapper pattern (its own CSS file, theme properties only).
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(web): import an HTML file as a new document`.

### Task 8: End to end, and the other documents

**Files:**

- Create: `apps/web/e2e/import-export.e2e.ts`
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (4.12 row, 7.3, 7.4), `docs/superpowers/specs/2026-12-18-copies-design.md` ("Export is Milestone 7" → "Export is 4.12"), `docs/superpowers/specs/2026-12-07-design-system-design.md` (§4.4 "⋯" menu; Import beside New document)

- [ ] **Step 1: Write the Playwright tests**, following `copies.e2e.ts`'s setup:
  - `exports and re-imports a document offline`: type a title and formatted text; Export as HTML (`page.waitForEvent('download')`), check the file name; `context.setOffline(true)`; Import the downloaded file; the new document opens with the same title and text and no banner.
  - `imports the Google fixture with the banner`: Import `packages/editor/src/interchange/fixtures/google-docs.html`; the banner names images and tables (and checklists, if Task 6 found them lost); a heading and the Arabic paragraph are on the page.
  - `refuses a zip`: a small `.zip` set on the input → "Choose an .html file".
- [ ] **Step 2: Run** `pnpm test:e2e -- import-export` → PASS (the features exist; fix what fails).
- [ ] **Step 3: Update the three documents** with the wording in the design's "Other documents to change", and the slice plan's 4.12 row with "Design: … Plan: `docs/superpowers/plans/2026-12-21-import-export.md`."
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test` → all pass.
- [ ] **Step 5: Commit** `test(web): import and export end to end; docs: 4.12`.
