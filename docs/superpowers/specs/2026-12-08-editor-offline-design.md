# Editor, offline (task 2.3a): design

Status: approved by the maintainer · 2026-12-08

This is task 2.3a of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). The maintainer split task 2.3 (Editor) in two on 2026-12-08: **2.3a**, the document screen working entirely on the device, and **2.3b**, its live connection to the Hocuspocus server. This design covers 2.3a. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. "The design system" means `docs/superpowers/specs/2026-12-07-design-system-design.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

Opening a document shows its screen: a header with the title, and the page with a rich-text editor. A user can rename the document and write in it with no server involved. The content saves on this device through content persistence (ADR 0005) and is there again after a reload. This is the editor every later task builds on: 2.3b connects it to the server, 4.1 adds cursors, 4.2 the toolbar, 4.10 comments.

It replaces the placeholder component at `routes/_signed-in/documents.$documentId.tsx` (task 2.2) and keeps its path.

## The split (maintainer, 2026-12-08)

| Task                     | Delivers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **2.3a Editor, offline** | This design.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **2.3b Editor, live**    | `HocuspocusProvider` on the content session (token passed as a function), connecting only once the document's create has synced (spec §7.2). The server's read-only answer overrides the local one. The header status line. The outdated-schema stateless message, the outdated-app banner's Update action, and remembering "outdated" across restarts (ADR 0004). The refusal reasons from the server core design, `unavailable` handled as retryable. A start script for `apps/server` (needs a dependency choice). Tests through an in-process server. |

2.4 (Share dialog) comes after 2.3b. The slice plan's milestone 2 table is updated to show both rows.

## Goals

- **The document route** renders the document screen for a document on this device: header, banners, page.
- **The title field** in the header writes through `renameDocument` (`packages/sync`).
- **The editor**: Tiptap with the content schema, bound to the content `Y.Doc` (`doc:{id}`, fragment `CONTENT_FIELD`), loaded from and saved to content persistence. Formatting through keyboard shortcuts only (StarterKit's and the schema's own; no toolbar). Undo and redo through Yjs undo, which undoes only this user's changes.
- **Read-only** for viewers and commenters, decided from this user's access grant on the device, with the design system's read-only banner.
- **Content check**: `enableContentCheck` on, and a `contentError` makes the editor non-editable and shows the outdated-app banner, never discarding content (ADR 0004, `CLAUDE.md`).
- **States**: loading (the page with skeleton lines), missing (as today), and a failed load.
- **Phone layout** of the header and page (design system §4.5).

## Non-goals

- **Anything that talks to the server**: the provider, the status line, server refusals, the outdated-schema message, the server start script (all 2.3b).
- **Remembering "outdated" across restarts** and the Update action (2.3b). 2.3a's lock lasts while the editor is open.
- **The toolbar** (4.2), **presence and cursors** (4.1), **comments and the comments `Y.Doc`** (4.10).
- **Share button and "⋯" menu** (2.4, 4.x).
- **The trashed view and its banner** (4.8), **access lost** (5.3a).
- **Recording the open in Recent** (`recordOpened`, 4.7).

## Anti-goals

- **Discarding or replacing content.** No code path in 2.3a writes content except the editor through the Yjs binding. A content error locks the editor; it never resets the doc.
- **Computing a role in TypeScript.** The client reads the role field of this user's own grant row; it never derives a role from other facts (see "Read-only").
- **The UI waiting on the network.** Nothing on this screen waits for a request.
- **An empty editor that fills in.** The editor is created only after the stored content is in the doc, so an edit can never land before the load and the page never flashes empty.

## Dependencies (maintainer approved, 2026-12-08)

Pinned exactly, at the Tiptap version already installed:

- `packages/editor`: `@tiptap/extension-collaboration` 3.35.1.
- `apps/web`: `@tiptap/react` 3.35.1, `yjs` 13.6.33 (the version `packages/editor` and `apps/server` pin; added after the builder check, since the content session creates the `Y.Doc` in `apps/web`), and `@coauthor/editor` (`workspace:*`), which it doesn't depend on yet.

If either version is inside the repo's 7-day release-age window or needs a different `@tiptap/y-tiptap` than the installed 3.3.1, the builder stops and asks.

## Approaches (maintainer picked A, 2026-12-08)

|                | Approach                                                                                                                                                                                                                    | Trade-off                                                                                                                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (chosen)** | **A content session in plain TypeScript** owns the `Y.Doc`'s lifecycle (create, attach persistence, loaded, close), with a thin React hook around it. The editor component creates Tiptap only once the session has loaded. | Testable without React, including convergence. 2.3b adds the provider in one place, with teardown order already handled. One more file, and a small abstraction before its second user (which 2.3b is already planned to be). |
| B              | **Everything in the editor component's effects.**                                                                                                                                                                           | Fewer files. But the lifecycle is testable only by rendering, React's development double mount makes teardown fiddly, and 2.3b would thread the provider through the same effects.                                            |

## Design

### Editor extensions (`packages/editor`)

A new export, `editorExtensions(doc: Y.Doc): Extensions` (name: call): `contentExtensions` plus `Collaboration.configure({ document: doc, field: CONTENT_FIELD })`. The binding's settings sit beside the schema they depend on, and no app assembles them. **(call)** It is exported from the package's main entry. The server never imports it (it has no editor).

Collaboration's undo replaces Tiptap's history, which `contentExtensions` already turns off (`undoRedo: false`). Adding the binding is not a schema change: it adds no node, mark or attribute, so `CONTENT_SCHEMA_VERSION` stays 1.

### Content session (`apps/web/src/editor/content-session.ts`)

```ts
type ContentSession = {
  readonly doc: Y.Doc;
  /** Resolves once stored content is in `doc`; rejects if it can't load. */
  readonly loaded: Promise<void>;
  /** Detaches persistence, then destroys the doc. Idempotent. */
  close(): void;
};

openContentSession(db: LocalDatabase, documentId: Uuid): ContentSession;
```

- Creates a `Y.Doc` and calls `attachPersistence(db, doc, documentId)` (`@coauthor/editor/persistence`; the content key is the bare document ID, spec §7.1). `loaded` is the handle's `whenSynced`.
- `close()` detaches persistence, then destroys the doc. **(call: in that order, so persistence never sees a destroyed doc's last update as a write. 2.3b adds "destroy the provider" first.)**
- **One session per open**, not shared between components or cached across navigations. **(call: one editor per document screen in V1; a cache is a later optimization.)**
- **When the stored content is deleted while open** (a pull removed the document: purge, revocation, leave), persistence detaches itself (1.2). The route then sees the metadata row gone and shows the missing state, which unmounts the editor and closes the session.

`useContentSession(db, documentId)` opens a session in an effect and closes it on cleanup or when `documentId` changes. It returns `{ status: 'loading' } | { status: 'loaded', doc } | { status: 'failed' }`. React's development double mount opens, closes and reopens; each close is complete, so that is harmless.

### Role and read-only

`useOwnRole(db, documentId, userId)` (name: call) is a `useLiveQuery` on this user's own grant, by its primary key `['document', documentId, 'user', userId]`. It returns the grant's `role` if the grant exists and `revokedAt` is null, otherwise `null`. It never looks at other grants. **(call: V1 has only direct user grants, and the grant row's role is the value `effective_role` would return for it. When V2 adds group or project grants, this changes to reading a role the server hands down; it is one function to replace.)**

| Role on this device | Editor    | Title          | Banner                                                                                 |
| ------------------- | --------- | -------------- | -------------------------------------------------------------------------------------- |
| `owner`, `editor`   | editable  | editable input | none                                                                                   |
| `commenter`         | read-only | heading        | "You can view and comment on this document"                                            |
| `viewer`            | read-only | heading        | "You can view this document"                                                           |
| no live grant       | read-only | heading        | none **(call: pull removes such documents soon; 2.3b's server answer decides online)** |

A document created on this device has its owner grant locally from the start (`createDocument` writes it), so it opens editable offline. 2.3b makes the server's answer final once connected.

A trashed document (`deletedAt` set) is reached only by URL, since lists hide it. Its owner sees it read-only with no banner; anyone else sees "This document is in Trash." in place of the screen, since only the owner may open it (spec §2). 4.8 replaces both with its banner, Restore, and the "Moved to trash by {name}" state. **(call)**

### Content check

The editor sets `enableContentCheck: true` and handles `onContentError` by calling `editor.setEditable(false)` and showing the outdated-app banner, "Update coauthor to keep editing", without its Update action (2.3b adds the action and the persistence). Content is never cleared or replaced. The lock lasts until the editor unmounts. **(call)**

Banner order when several apply: outdated app first, then read-only. **(call)**

### The document screen

- **Route component** (`routes/_signed-in/documents.$documentId.tsx`): reads the document row (`useLiveQuery`, as the placeholder does) and the role. While the row is loading it renders nothing; if missing or purged, today's "This document isn't on this device." Otherwise it renders `DocumentScreen`. The route reads `userId` from the `_signed-in` route context.
- **`DocumentScreen`**: the header, the banners, and the page. The page shows skeleton lines while the session is loading (design system §5: no spinner on content) and "This document couldn't be opened on this device. Reload to try again." **(call: wording)** if it failed.
- **Header** (glass, design system §3.4 and §4.4): the title only in 2.3a.
  - **Editable title**: an `<input>` with an accessible name of "Title", placeholder "Untitled document", `maxLength` 500 (the `documents.title` check). Typing updates the field at once; the field calls `renameDocument` 500 ms after the last keystroke, and immediately on blur, Enter and unmount. **(call, after the builder check: the outbox merges a rename only into an unsent `document.update` with `attempts === 0` (`packages/sync/src/outbox.ts`), and the worker pushes about 100 ms after an entry appears, so writing on every keystroke would send one update per keystroke while online.)** The input keeps its own value while focused and takes the row's value when not focused, so a pulled rename never moves the cursor mid-typing. **(call)** Enter moves focus to the editor. **(call)**
  - **Read-only title**: `<h1>` with `displayTitle(title)`.
  - On a rename failure (for example signed out in another tab), the field keeps the typed value and shows nothing in 2.3a; the signed-in guard handles sign-out as in 2.2. **(call)**
- **Banners**: ply `alert`, colored with the `--co-*` tokens, between the header and the page, full page width (design system §4.4, §5). Words and an icon, never color alone.
- **Page** (design system §3.3): an `<article>` holding Tiptap's `EditorContent`, 680 px wide on desktop with 56–64 px padding, theme-following colors, 4 px corners. The editor's content area has an accessible name (the document's display title). **(call)**
- **Phone layout** (design system §4.5): the page fills the width with 20 px padding and no border or shadow; the title truncates. **The document header replaces the shell's phone top bar** (design system §4.5: menu button, then the title), so a phone shows one bar, not two (maintainer, 2026-12-08, which brings `apps/web/src/shell/PhoneNavigation.tsx` into this task's scope):
  - `PhoneNavigation` provides a context with what the menu button needs (open state, the drawer's ID, the toggle, and the button ref it returns focus to), and a `PhoneMenuButton` component that renders the existing button from it. The top bar uses that component, so it behaves exactly as today.
  - A route opts out of the shell's top bar through its route `staticData` (for example `ownTopBar: true`; name: call). `PhoneNavigation` reads it from the current matches and omits its own `<header>`. Only the document route sets it.
  - On phones, `DocumentHeader` renders `PhoneMenuButton` first. While the drawer is open, the document header is inert like the rest of the page, as today.
  - Tests: the shell's existing phone tests still pass; on the document route at a phone width there is one menu button, it opens the drawer, and Escape returns focus to it.

### Styling

ply classes from `PLY.md` and semantic HTML first; custom CSS only with ply and `--co-*` custom properties. Tiptap's content styles (headings, lists, checklists, code, blockquote, the preset colors' CSS variables) come from one stylesheet for the page. Focus outlines and `prefers-reduced-motion` stay untouched.

### Files

```
packages/editor/
  src/editor-extensions.ts        # editorExtensions(doc)
  src/editor-extensions.test.ts
  src/index.ts                    # export it
  package.json                    # @tiptap/extension-collaboration
apps/web/
  package.json                    # @tiptap/react, yjs, @coauthor/editor
  src/shell/PhoneNavigation.tsx   # menu button context, PhoneMenuButton, route opt-out
  src/shell/PhoneMenuButton.tsx
  src/editor/content-session.ts   # openContentSession
  src/editor/content-session.test.ts
  src/editor/use-content-session.ts
  src/editor/use-own-role.ts
  src/editor/DocumentScreen.tsx   # header, banners, page
  src/editor/DocumentHeader.tsx
  src/editor/TitleField.tsx
  src/editor/DocumentBanner.tsx
  src/editor/ContentEditor.tsx    # Tiptap, read-only, content check
  src/editor/*.css
  src/editor/*.test.tsx
  src/routes/_signed-in/documents.$documentId.tsx
docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md   # 2.3a/2.3b rows
```

No migration, no Dexie version block, no `packages/shared` change, no schema change.

## Tests

**`packages/editor`** (Vitest in Node):

- `editorExtensions(doc)` builds the same schema as `contentSchema`.

**`apps/web`** (Vitest with jsdom, React Testing Library, `fake-indexeddb`):

- **Convergence** (`CLAUDE.md`'s Yjs layer): two editors on two `Y.Doc`s, each with `editorExtensions`, make different edits; their updates are applied to the other in different orders; both docs and both editors' ProseMirror JSON end equal. **(call, after the builder check: the Collaboration binding needs a mounted editor view, and only `apps/web` has jsdom, so these tests live there rather than adding jsdom to `packages/editor`.)**
- Yjs undo undoes a local edit and leaves a remote one.

- **Content session**: content written in one session is in the next session's doc after `loaded`; `close` is idempotent; closing before load rejects `loaded` without an unhandled rejection; content written while open reaches the database (an independent read through a second session).
- **The route**: a new document opens editable with an empty page; typed text survives unmounting and reopening the route; typing a title renames the document once, after the pause or on blur (the row, and one `document.update` entry besides the create); a pulled rename shows in the field when it isn't focused and doesn't replace text while it is.
- **Roles**: owner and editor get an editable editor and no banner; commenter and viewer get a read-only editor, an `<h1>` title and their banner text; no grant is read-only with no banner; a trashed document is read-only for its owner and shows "This document is in Trash." to anyone else.
- **States**: skeleton while loading; the missing-document message; the failed-load message when persistence rejects.
- **Content check**: content the schema can't parse (a doc holding an unknown node type) makes the editor non-editable, shows the outdated-app banner, and leaves the `Y.Doc` unchanged.
- **Removal while open**: deleting the document's metadata and content (as a pull would) replaces the editor with the missing-document message without an error.
- **Phone layout** at a phone width: no page border, full width; one top bar holding the menu button and the title, with the drawer behaving as on other routes.

- **Right-to-left and escaping (maintainer, 2026-12-08):** Arabic, mixed-direction, bidi-control and markup-like titles and content round-trip unchanged and show as text, never markup. The title field and heading use `dir="auto"`; each content block takes its direction from its own text (`unicode-bidi: plaintext`, `text-align: start`), and content CSS uses logical properties only. Nothing about direction is stored in the document; a thorough pass belongs to 4.12.

No Playwright in 2.3a: no flow it covers changes until 2.3b and 2.5.

## Left to the builder

- Component and hook internals, file-internal structure, CSS details within the design system.
- Skeleton line count and widths.
- Which keyboard shortcuts exist beyond StarterKit's defaults (none are added unless a schema extension already defines them).
- Test fixtures and helpers.
