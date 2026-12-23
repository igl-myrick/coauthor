# Import and export (task 4.12): design

Status: draft for maintainer approval · 2026-12-21 · builder check answered 2026-12-21

This is task 4.12 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`, §3.2 and the 4.12 row). It adds to the document screen (2.3, 4.11's "⋯" menu), the home screen (2.2) and `packages/editor`. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

The V1 user story ends with "a rich-text document they can import and export". Today a document can't leave coauthor except by copying its text, and nothing written elsewhere can come in except by pasting. This task adds:

- **Import:** an HTML file becomes a new document, from two sources (maintainer, 2026-12-21): **Google Docs' "Download → Web page"** and **coauthor's own exports**.
- **Export:** a document saved as a standalone HTML file, and printed or saved as PDF through the browser's print.
- **A right-to-left pass** (maintainer, 2026-12-08): Arabic, Hebrew and mixed-direction text, bidi control characters, `dir`, and HTML escaping, each way, with tests.

## Goals

- Import from the home screen, beside New document; Export as HTML and Print in the document's "⋯" menu (design system, Milestone 4 table).
- A Google Docs export imports with its headings, lists (nested), checklists, bold/italic/underline/strikethrough, colors, highlights and links.
- coauthor's own export imports back to the same content and title.
- Anything dropped on import (images, tables) is named in a banner on the new document.
- Right-to-left blocks show correctly in the editor, in exports and in print, including list bullets and indentation.
- Works on phones (design system §4.5).

## Non-goals

- Zip files. Google's web page download is a zip; the user unzips it themselves. Import doesn't read zips or explain them (maintainer, 2026-12-21).
- Images and tables (images: 7.3; tables: not in V1). They are dropped and named in the banner.
- Markdown (7.4) and `.docx` (V2).
- Exporting or importing comments.
- Storing direction in the document (see Approaches).
- Desktop-specific print (Electron's `printToPDF`); milestone 6 decides whether the browser print path is enough there.

## Anti-goals

- Content dropped silently on import.
- Import replacing an existing document's content (`CLAUDE.md`; import always creates a new document).
- Imported HTML that runs script, loads remote resources, or is ever inserted into the live page.
- Export wording or gating that implies protection: export is available whatever the owner's copy setting (below).
- An export from an app that doesn't know part of the content schema, missing that part (ADR 0004).

## Constraints

- No migration, no dependency, no content schema change, no new Dexie version, no server change.
- Import writes the row and content through `createDocument(db, { title, content })` in one transaction (4.11); `y-dexie` stays inside `packages/editor`.
- Conversion lives in one import/export module in `packages/editor`, so later formats add a converter there (slice plan §3.2).
- Titles go through `limitTitle` (`packages/shared`, 4.11a).
- ply only, per `PLY.md`.

## Approaches

### Direction (maintainer, 2026-12-21: A)

Today each content block takes its direction from its own text (`unicode-bidi: plaintext`, `text-align: start`), but the CSS `direction` stays left to right. So bullets, numbers, checkboxes and `padding-inline-start` sit on the left of an Arabic list item whose text is right-aligned.

|               | Approach                                               | Trade-off                                                                                                                                                                                                                                                    |
| ------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. Chosen** | **Store nothing; render `dir="auto"` on every block.** | Fixes bullets and indentation; no schema change, outdated clients unaffected. An imported `dir="rtl"` is dropped, so an Arabic paragraph that starts with a Latin word ("iPhone …") reads left to right, with no way to change it.                           |
| B. Rejected   | **Store a per-block `dir` attribute.**                 | Imports keep their direction exactly and map to `.docx` (`w:bidi`) later. A schema bump makes outdated clients read-only (ADR 0004), and it needs a toolbar control or only imports could set it. It can still be added later as a plain addition if needed. |

### Scope (maintainer, 2026-12-21: one task)

|            | Approach                                                    | Trade-off                                                                       |
| ---------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Chosen** | **One task.**                                               | Matches the slice plan; one branch and one review, about twice 4.11's size.     |
| Rejected   | **4.12a Export, then 4.12b Import.**                        | Smaller reviews; export first, since import's round-trip tests read its format. |
| Rejected   | **Three tasks, `dir="auto"` in the editor as its own fix.** | Separable, but small, and export applies the same rule.                         |

### Export and the copy setting (maintainer, 2026-12-21: always available)

|            | Approach                                        | Trade-off                                                                                                                     |
| ---------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **Export always available.**                    | Honest: 4.11's hint already says the setting "only removes 'Make a copy'". Print can't be blocked anyway.                     |
| Rejected   | **Disabled when the owner turned off copying.** | Closer to what an owner may mean, but needs new hint wording and print still gets past it, edging toward implying protection. |

### What a non-HTML file gets (maintainer, 2026-12-21: plain message)

|            | Approach                                                        | Trade-off                                                                               |
| ---------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Chosen** | **"Choose an .html file"**, for a zip or any other file.        | Simple; says only what import takes. Google users who don't know to unzip may be stuck. |
| Rejected   | **A zip-specific message explaining Google's zipped download.** | Helps Google users on the mistake, at the cost of more copy.                            |
| Rejected   | **A standing hint under Import.**                               | Helps before the mistake; clutters home for everyone.                                   |

### Reading Google's HTML (one sensible way)

|            | Approach                                                             | Why                                                                                                                     |
| ---------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **An inert pass over a `DOMParser` document before `generateJSON`.** | Resolves the few CSS properties we map from the `<style>` rules onto elements; nothing runs or loads.                   |
| Rejected   | **Render into a hidden frame and read computed styles.**             | Exact styles, but the file becomes a live document: its images and other resources load.                                |
| Rejected   | **Teach each extension's `parseHTML` about Google's classes.**       | Spreads one source's quirks across the schema; class rules aren't visible to `parseHTML` without resolving them anyway. |

## Design

### Direction in the editor

- A display-only ProseMirror plugin in `packages/editor` (added to `editorExtensions`, not `contentExtensions`) puts a node decoration `dir="auto"` on every textblock and list item: paragraph, heading, list item, task item, blockquote, code block. Decorations aren't part of the schema or the `Y.Doc` **(call: a Tiptap global attribute would be a schema attribute, even with a default)**.
- Keep `unicode-bidi: plaintext` and `text-align: start` as they are; with `dir="auto"` the element's own `direction` now follows its first strong character, so bullets, numbers, checkboxes and logical padding move with it.
- Lists: the marker side follows the `li`'s direction, so a list mixing Arabic and English items has markers on each item's own side **(call; Google Docs and browsers do the same with per-item `dir`)**.
- The title field already uses `dir="auto"`.

### The import/export module (`packages/editor`)

One module (e.g. `src/interchange/`, exported from the package index) with:

- `exportHtml(doc: Y.Doc, title: string): string`
- `importHtml(html: string, fileName: string): { title: string; content: Y.Doc; dropped: DroppedKind[] }`, where `DroppedKind` is `'image' | 'table' | 'checklist'` for now.
- `decodeHtmlFile(bytes: Uint8Array): string | null` (charset handling, below); `null` when the bytes aren't HTML.

All parsing uses `DOMParser` (`text/html`), never `innerHTML` on the live document. A `DOMParser` document doesn't run scripts or load images. `packages/editor` has no DOM test environment today; `apps/web` has `jsdom` 31.0.1. Its tests need one: `jsdom` 31.0.1 becomes a dev dependency of `packages/editor` (maintainer, 2026-12-21), so the module and its DOM tests live together.

### Export as HTML

- Content: the `Y.Doc`'s content fragment as ProseMirror JSON (as `rebuildContent` reads it), then `generateHTML(json, contentExtensions)`.
- Post-processing on a `DOMParser` document:
  - `dir="auto"` on every block element the editor decorates.
  - Preset colors (`data-text-color`, `data-highlight-color` with a preset name) gain inline `color` / `background-color` with the preset's **light** hex value (design system §3.8, "Export uses the light values"). The `data-` attribute stays, so our own import reads the preset back as a preset. Custom colors are already inline.
- The file:

  ```html
  <!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <meta name="generator" content="coauthor" />
      <title>{title}</title>
      <style>
        /* small stylesheet: readable width, light colors, checklist layout, logical properties only */
      </style>
    </head>
    <body>
      <h1 data-coauthor-title>{title}</h1>
      <main>{content}</main>
    </body>
  </html>
  ```

- **The title heading** (`data-coauthor-title`) is shown so the file reads well opened on its own, and our import takes it as the title and leaves it out of the content, so a round trip doesn't add the title to the body. The title heading has `dir="auto"`. An untitled document exports with `displayTitle`'s "Untitled document" in `<title>` and the heading **(call)**, and imports back with that title.
- Text is escaped by the DOM serializer (`XMLSerializer` or `outerHTML` on the parsed document), never by string concatenation; the title is set with `textContent`.
- Bidi control characters (U+202A–U+202E, U+2066–U+2069) and marks (U+200E, U+200F) are text: exported and imported unchanged, never stripped or turned into `dir` **(call)**.
- File name: the display title with characters invalid in file names (`\ / : * ? " < > |` and control characters) replaced, trimmed, then `.html`; cut to a safe length on whole characters (`Intl.Segmenter`) **(call; builder picks the length, about 100 characters)**. Downloaded with a `Blob` and an `<a download>`.
- The stylesheet is the builder's, within: no remote fonts or resources, logical properties only, light page.

### Print

- **Print or save as PDF** in the "⋯" menu calls `window.print()`.
- A `@media print` stylesheet for the document screen: white page and black text, preset colors at their light values (the `coauthor-light` color variables applied to the page in print), the title as a heading, no rail, header controls, toolbar, banners, presence cursors, comment highlights, thread cards or margin **(call)**. Links print as text with their underline.
- Phones: the browser's own print sheet.

### The "⋯" menu

- Gains **Export as HTML** and **Print or save as PDF** after Make a copy, separated from it **(call)**.
- Available to every role, offline, and whatever `allowCopies` says.
- Hidden until the content has loaded. Disabled with the hint "Update the app to export" (and "Update the app to print") when the app is outdated or the content check failed, as for Make a copy **(call)**. Hidden, like Make a copy, once the server has refused the connection (`forbidden`, `not_found`): the no-access banner says why, and someone who just lost access isn't offered a way to take the document with them **(call, after the builder check)**.
- In Trash (the owner's read-only view), the menu shows the two export items; Make a copy stays hidden there **(call: exporting a trashed document is reading it)**. When the create was rejected, export still works: it reads local content **(call)**.
- `DocumentMenu` today takes one `CopyAvailability`; it gains the export entries and their availability, and stops returning `null` when Make a copy is hidden but export isn't.

### Import

**Where:** an **Import** button beside New document: in the rail on tablet and desktop, and in the All documents empty state beside its New document. On phones, where New document is the list header's "+", Import is in the drawer **(call; builder places it within the design system)**. Lucide `FileUp` **(call)**.

**The flow** (a function in `apps/web/src/documents/`, e.g. `import-document.ts`, and the button component):

1. A hidden `<input type="file" accept=".html,.htm,text/html">`.
2. Read the file's bytes. Files over 10 MB are refused with "That file is too large to import." **(call)**.
3. `decodeHtmlFile`: a byte-order mark wins; otherwise a `<meta charset>` or `<meta http-equiv="Content-Type">` in the first 1,024 bytes; otherwise UTF-8. Decoded with `TextDecoder` (which knows windows-1255 and windows-1256). An unknown label falls back to UTF-8. The result must look like HTML (a `<html>`, `<body>` or `<!doctype html>` near the start, case-insensitive, after whitespace and comments); otherwise, and for an empty file, the message is **"Choose an .html file"**.
4. `importHtml` (below).
5. `createDocument(db, { title, content })`: row, owner grant, outbox entry and content in one transaction. Works offline.
6. Open the new document, passing the dropped kinds to it for the banner (below).

Errors before step 5 show where the button is: an alert under it in the rail or empty state **(call: no toasts until 5.5; builder may reuse the list's alert pattern from 4.7)**. A failure writing to this device says "Couldn't import on this device." While importing, the button reads "Importing…" and is disabled.

**The banner:** a new `DocumentBanner` kind, `import-incomplete`, dismissible: "Some content wasn't imported: images, tables, checklists." listing only the kinds affected, in that order. For checklists the wording stays the same though their text arrives as bulleted items (step 4). It is shown once, after the import, in the tab that imported; it isn't stored **(call: the dropped kinds travel with the navigation, as typed router state or a one-shot Zustand entry; the builder picks, keeping it out of Dexie)**.

### `importHtml`

On a `DOMParser` document, in order:

1. **Title:** a `[data-coauthor-title]` element's text (then removed), else `<title>`'s text, else the file name without its extension; whitespace collapsed and trimmed; `limitTitle`. Empty → untitled (`''`).
2. **Our own exports:** recognized by `<meta name="generator" content="coauthor">`. Steps 3–5 are skipped; everything our export writes, `generateJSON` already reads.
3. **Google's styles:** read the `<style>` elements' rules with the parsed document's CSSOM (`sheet.cssRules`, available on a `DOMParser` document in browsers; check jsdom) or a small parser of `.class{prop:value}` rules if not. For each element, apply from its classes only these properties, as inline styles, without overriding inline styles already there: `font-weight` (≥ 600 → bold), `font-style: italic`, `text-decoration` / `text-decoration-line` (`underline`, `line-through`), `color`, `background-color`, and `font-family` when its first family is a monospace font (Courier New, Consolas, Roboto Mono, Source Code Pro, or the generic `monospace`), which becomes inline code by wrapping the text in `<code>` **(call, after the builder check)**. Nothing else (sizes, other fonts, spacing, indents, `vertical-align`) is carried over. An indented paragraph imports as a plain paragraph, not a blockquote: Google has no blockquote, and an indent alone doesn't mean a quotation **(call)**. The existing marks then parse them from inline style, as on paste.
4. **Google's lists:** Google writes nested lists as sibling `<ul>`/`<ol>` with the level in a class (`lst-kix_<id>-<level>`). Rebuild nesting: consecutive list elements become one list, and each item of level _n_ goes into the previous item of level _n − 1_. Ordered vs bulleted comes from the element. Google's checklists, if the export marks them recognizably (a checkbox glyph or class), become task items with their checked state. If it doesn't (plain bullets, or the boxes as images), they import as bulleted items with their text, and `'checklist'` is reported as dropped so the banner names it (maintainer, 2026-12-21: warn, and bring them in as bullets). Which case applies is **confirmed with the fixture** (below).
5. **Google's links:** an `href` of the form `https://www.google.com/url?q=<target>&…` becomes `<target>`, then goes through the usual `isAllowedLinkUri` check. Other links are unchanged.
6. **Dropped content:** note whether the body has `<img>` (or `<svg>`, `<picture>`) and `<table>`, then remove images. Tables are left in place: Tiptap parses their cell text as paragraphs, so the text isn't lost **(call; check with the fixture that the result reads sensibly)**. Both are reported as dropped.
7. Drop `dir` attributes and `direction`/`text-align` styles: direction comes from the text (Approaches, A).
8. `generateJSON(body, contentExtensions)`; then the usual parse rules apply (colors normalized to `#rrggbb` or presets, pasted black dropped, unsafe links removed).
9. `prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD)`.

Google's own "Title" and "Subtitle" paragraph styles (`p.title`, `p.subtitle`) import as plain paragraphs with their resolved formatting **(call)**; the document's title comes from `<title>`.

### Google Docs fixture

The maintainer provides the fixture (maintainer task; the build starts with export and the editor's direction, and the fixture is needed before import starts): a Google Doc containing:

- the Title style, H1–H3, normal paragraphs
- bold, italic, underline, strikethrough, inline code (a monospace font), each alone and combined
- text colors (a preset-like color, a custom color, and black), highlights
- a link
- a bulleted list nested three deep, a numbered list nested two deep, a checklist with checked and unchecked items
- an indented paragraph (its text should survive as a plain paragraph), a horizontal line
- an Arabic paragraph, a Hebrew paragraph, an Arabic paragraph starting with a Latin word, a mixed-direction list
- an image and a 2×2 table

Downloaded as File → Download → Web page, unzipped, with the `.html` committed under `packages/editor/src/interchange/fixtures/` (images folder not committed). What the fixture shows decides the open details in steps 3–6; the builder adjusts those steps to it and records what changed under "As built".

## Tests

| What                                                                                                                                                                                                                                                                      | Layer                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Round trip: `exportHtml` then `importHtml` gives the same ProseMirror JSON and title, for every §3.1 feature, presets and custom colors, untitled, a 500-character emoji title                                                                                            | Vitest, DOM environment                     |
| Direction and escaping, each way: Arabic, Hebrew, mixed-direction blocks and lists, bidi controls and marks, markup-like text (`<script>`, `&amp;`, `"`, `</title>`) in title and content survive as text                                                                 | Vitest, DOM environment                     |
| Export: `dir="auto"` on every block, light hex for presets with the `data-` attribute kept, no remote resources, title escaped, file name sanitized                                                                                                                       | Vitest                                      |
| Google fixture: headings, marks, monospace as inline code, indented paragraph as a paragraph, colors (black dropped), highlights, nested lists, checklist, unwrapped link, Arabic/Hebrew text, image and table reported as dropped, table text kept, title from `<title>` | Vitest, DOM environment                     |
| `decodeHtmlFile`: BOM, `<meta charset>` (windows-1256 Arabic), `http-equiv`, unknown label, empty, non-HTML (zip bytes, plain text)                                                                                                                                       | Vitest                                      |
| Hostile HTML: `<script>`, `onerror`, `javascript:` links, `<iframe>`, `<style>` with `url()`: nothing runs, nothing is fetched, unsafe links removed                                                                                                                      | Vitest, DOM environment                     |
| The `dir="auto"` decoration on each block type, and none stored in the `Y.Doc`                                                                                                                                                                                            | Vitest (`apps/web`, mounted editor)         |
| Import flow: creates one document with row and content together; non-HTML, too large and a failed write create nothing; "Importing…"                                                                                                                                      | Vitest, `fake-indexeddb`                    |
| Import button, banner wording per dropped kind and dismiss, "⋯" menu items and their disabled hints, menu in Trash                                                                                                                                                        | Vitest + React Testing Library              |
| Print stylesheet hides app chrome and comment highlights                                                                                                                                                                                                                  | Vitest (CSS test, as `content-css.test.ts`) |
| Import an exported document offline and see it with the banner absent; import the Google fixture and see the banner; export downloads a file                                                                                                                              | Playwright                                  |

## Other documents to change

- **Slice plan:** the 4.12 row points to this design. 7.3 (images): "Import brings images in and drops them from the import banner (4.12)." 7.4 (Markdown): "A Markdown import uses 4.12's banner for anything it drops." Tables stay in the banner until V2 plans them.
- **Copies design** (`2026-12-18-copies-design.md`): its non-goal "Export is Milestone 7" becomes "Export is 4.12".
- **Design system** §4.4: the "⋯" document menu holds Make a copy (4.11), Export as HTML and Print or save as PDF (4.12); the home screen has Import beside New document.

## Left to the builder

- Module and file names within `packages/editor` and `apps/web`.
- The export stylesheet and the print stylesheet's details, within the design system.
- How the dropped kinds reach the new document's screen (router state or a one-shot store entry, never Dexie).
- Where Import sits on phones, within the design system.
- The file name's length limit.
- Adjusting `importHtml` steps 3–6 to what the fixture shows.

## As built

What the maintainer's Google Docs fixture (`packages/editor/src/interchange/fixtures/google-docs.html`, 2026-12-21) showed, and what changed:

- **Checklists:** Google writes a checklist as an ordinary bullet list (the same `●` marker, `list-style-type: none`); a checked item is struck through on the `<li>` itself, and nothing else marks the list. So a list with any item struck through on the `<li>` is taken as a checklist: it imports as bullets, checked items keep their strikethrough, and `'checklist'` is reported. A checklist with nothing checked can't be told from a bullet list and imports as one without a word; a bullet list struck through on an item is reported as a checklist **(call)**.
- **Colors:** class colors are not carried onto heading, title or subtitle text (Google's style defaults, `#434343` and `#666666`, would be nearly invisible on the dark page) or onto links (`#1155cc` and the underline are how Google shows links) **(call)**. Near-black from text pasted into Google (`#202122` from Wikipedia) is kept as a custom color: only exact `#000000` is dropped, as on paste.
- **Class rules** are read with a small parser that keeps only rules whose selector is one class (`.name{…}`, in a selector list too), skipping comments, at-rules such as `@media` with their blocks, and descendant or compound selectors, always, rather than the CSSOM: Google's sheet is only that shape, the result is the same in jsdom and browsers, and another file's `.a .b` rule never colors every `.b` **(call)**. Each element looks up its own classes; the later rule wins.
- **Fixture updated 2026-12-21** with a highlight (Google writes `#ffff00`), Roboto Mono text (imports as inline code, after the eight no-break spaces Google writes for its indent) and right-to-left bullet and numbered lists with an Arabic item; tests cover each. The hand-written tests stay for the other monospace fonts.
- **Our own exports come back exactly** (2026-12-22, milestone 4 review). In a file with coauthor's `generator` meta, repeated, leading and trailing spaces and tabs are kept (the parser's `preserveWhitespace`), in the title too, and the export's stylesheet shows them (`white-space: pre-wrap`). Black text is kept (maintainer, 2026-12-22): someone chose it in the color picker. Any other file still collapses whitespace, as HTML shows it, and still has black dropped, as on paste. This replaces step 8's "pasted black dropped" for our own exports. Line breaks another program adds between blocks make no empty paragraphs.
- **Plain text in a bold or italic list item stays plain** (same date): a class that says `font-weight: 400` or `font-style: normal` is carried over when something around it is bold or italic. Google puts strikethrough on the `<li>`, but the fixture's wholly bold and wholly italic items have it only on their text, so its files may never need this.
- **Fixture updated 2026-12-22** with a comment, a footnote, a page break, a partly bold link, and a bold and an italic list item. What it showed (maintainer, same date, agreed the fixes):
  - **Comments are left out**, and the banner names them ("comments", last). Google marks each in the text (`[a]`, `#cmnt1`) and writes what it says in a box at the end, which came in as the document's own text, readable by everyone it is shared with.
  - **Footnotes** keep their number and their text at the end, as plain text: the links between them led nowhere.
  - **Page breaks** are left out, without a word. Google writes one as a hidden `<hr>` inside a paragraph, which came in as a visible line and an empty paragraph.
- **On phones, the drawer closes when the page changes** (same date), so an import shows its new document. A refused file leaves it open, with the reason under Import.
- **No `<title>`** in an untitled Google export: the title comes from the file name.
- Any span with a `style` parses as a text style with no color (as on paste); it shows nothing.
- **Direction in the editor:** the `dir="auto"` decoration covers list items, task items and blockquotes only, the blocks whose bullet, number, checkbox, indentation or border follows the element's direction. Paragraphs, headings and code blocks already take their text's direction from CSS. Decorating every block cost about 6 ms a keystroke in a 1,500-paragraph document (`comments-typing.e2e.ts`: median 13.0 ms without, 19.5–21 ms with; 13.4 ms with lists and quotes only). Export still writes `dir="auto"` on every block **(call)**. List indentation moved from the list to each item, so it follows the item.
- **Highlights and text colors stay as written** (maintainer, 2026-12-21). Import keeps a custom color exactly, as paste does, even when it reads poorly on the dark page (Google's `#ffff00` highlight under light text): people adjust it themselves rather than have it changed to something they didn't choose. Not mapped to presets.
- **Charset:** a `<meta charset>` declaring UTF-16 (with no byte-order mark) reads as UTF-8, and `x-user-defined` as windows-1252, as browsers do.
- **The banner** clears when the document screen is left, so it shows once. The clear waits a task, so React StrictMode's extra unmount and mount in development don't clear it.
- **Print** shows the whole title from a heading on the page shown only in print (`.print-title`, hidden from screen readers since it never shows on screen); the header, title field included, is hidden in print, since the field cuts a long title to one line.
