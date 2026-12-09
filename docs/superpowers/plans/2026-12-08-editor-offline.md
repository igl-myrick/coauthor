# Editor, Offline (Task 2.3a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the placeholder document route with the document screen: a header with the title field, banners, and a Tiptap editor bound to the content `Y.Doc`, saved on the device through content persistence, with no server involved.

**Architecture:**

- `packages/editor` gains `editorExtensions(doc)`: the content schema plus the Collaboration binding on `CONTENT_FIELD`.
- `apps/web/src/editor/` holds the rest:
  - a plain-TypeScript content session (`Y.Doc` + `attachPersistence`, `loaded`, `close`) and its React hook;
  - a hook reading this user's own grant;
  - the editor, title field, banner, header and screen components.
- The route `routes/_signed-in/documents.$documentId.tsx` puts them together.
- On phones, the document header replaces the shell's top bar. The route opts out through `staticData`, and `PhoneNavigation` shares its menu button through a context.

**Tech Stack:** React 19, TanStack Router, Dexie + `dexie-react-hooks`, Tiptap 3.35.1 (`@tiptap/react`, `@tiptap/extension-collaboration`), Yjs 13.6.33, `@coauthor/editor`, `@coauthor/sync`, ply-css, `lucide-react`, Vitest + React Testing Library + `fake-indexeddb` (jsdom).

**Spec:** `docs/superpowers/specs/2026-12-08-editor-offline-design.md` (the design; read it first). Also:

- the design system, `docs/superpowers/specs/2026-12-07-design-system-design.md` §3.3, §3.4, §4.4, §4.5 and §5;
- ADR 0004, `docs/adr/0004-schema-additions-lock-out-outdated-clients.md`;
- content persistence, `docs/superpowers/specs/2026-12-05-content-persistence-design.md`.

## Global Constraints

- **Worktree and branch:** `.claude/worktrees/editor-offline`, branch `feat/editor-offline` (already created from `main`; the design is committed there). Never commit to `main` or touch `production`.
- **Dependencies (maintainer approved, 2026-12-08), pinned exactly:**
  - `packages/editor`: `@tiptap/extension-collaboration@3.35.1`;
  - `apps/web`: `@tiptap/react@3.35.1`, `yjs@13.6.33`, `@coauthor/editor@workspace:*`.

  Nothing else. If pnpm refuses a version (the 7-day release-age rule), or Collaboration 3.35.1 needs a `@tiptap/y-tiptap` other than 3.3.1, stop and ask.

- **Scope:** `packages/editor/src`, `packages/editor/package.json`, `apps/web/src`, `apps/web/package.json`, `pnpm-lock.yaml`. In the shell, only `PhoneNavigation.tsx`, a new `PhoneMenuButton.tsx`, `router.ts` (the `staticData` type) and their tests. No migration, no Dexie `version()` change, no `packages/shared` or `packages/sync` change, no schema change (`CONTENT_SCHEMA_VERSION` stays `1`).
- **Content is never written except by the editor through the Yjs binding.** No code clears, replaces or resets a `Y.Doc`.
- **Imports:** `y-dexie` is never imported. Persistence is `attachPersistence` from `@coauthor/editor/persistence`. Metadata writes go only through `renameDocument` from `@coauthor/sync`. Reads go through `useLiveQuery`. Nothing is copied into Zustand or TanStack Query.
- **Roles:** read only this user's own grant row's `role`. Never derive a role from other rows.
- **`routeTree.gen.ts`:** never hand-edit it. If a step changes it, regenerate it with `pnpm --filter @coauthor/web build` and commit the result.
- **Copy (exact):**

  | Where                          | Text                                                                    |
  | ------------------------------ | ----------------------------------------------------------------------- |
  | Viewer banner                  | `You can view this document`                                            |
  | Commenter banner               | `You can view and comment on this document`                             |
  | Outdated-app banner            | `Update coauthor to keep editing`                                       |
  | Missing document (unchanged)   | `This document isn't on this device.`                                   |
  | Trashed, non-owner             | `This document is in Trash.`                                            |
  | Failed load                    | `This document couldn't be opened on this device. Reload to try again.` |
  | Title placeholder and fallback | `Untitled document` (via `displayTitle`)                                |
  | Title input accessible name    | `Title`                                                                 |

- **Styling:**
  - ply classes from `PLY.md` only (`alert`, `sr-only`, `btn`, …), plus the theme's custom properties. No hard-coded colors.
  - Page: `--co-page-bg`, `--co-page-color`, `--co-page-border`, 4 px corners, 680 px wide, 56–64 px padding. On phones it fills the width, with 20 px padding and no border or shadow.
  - Header: glass, an `rgba` surface at about 55 % with a 20 px backdrop blur (design system §3.4).
  - Banners: ply `alert`, colored with `--co-warning` (outdated) or a neutral surface (read-only), with an icon and words, never color alone.
  - Each component gets its own `.css` file beside it.
- **Icons:** `lucide-react`, stroke 1.75, 18 px, `aria-hidden`. Read-only banner: `Eye`. Outdated banner: `TriangleAlert`.
- **Breakpoints:** `useLayout()` from `apps/web/src/shell/layout.ts`. Tests use `installMatchMedia(false, 375)` for phone.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` pass in the worktree.

## Review Focus

1. **Leaving within 500 ms of typing a title.** The rename must still be written (flushed on unmount), not lost. Test: Task 7.
2. **Going from one document straight to another** (the `$documentId` param changes and the route component stays mounted). The old session must close, and the editor must bind the new doc, with no text from A written into B. Test: Task 8.
3. **A pull lowers your role while the document is open** (editor → viewer). The editor turns read-only and the banner appears without a reload. Test: Task 8.
4. **Content the schema can't parse arrives while editing** (an update applied after mount, as another tab or a later pull would). The editor locks, and the `Y.Doc` is left unchanged. Test: Task 6.
5. **Pasting a title longer than 500 characters.** The field keeps 500, and the stored title is 500 characters, so the server's `char_length(title) <= 500` check never rejects it. Test: Task 7.

---

### Task 1: `editorExtensions` and the dependencies

**Files:**

- Modify: `packages/editor/package.json`, `apps/web/package.json`, `pnpm-lock.yaml`
- Create: `packages/editor/src/editor-extensions.ts`, `packages/editor/src/editor-extensions.test.ts`
- Modify: `packages/editor/src/index.ts`

**Interfaces:**

- Produces: `editorExtensions(doc: Y.Doc): Extensions`, exported from `@coauthor/editor`.

- [ ] **Step 1: Add the dependencies.** `pnpm --filter @coauthor/editor add -E @tiptap/extension-collaboration@3.35.1`; `pnpm --filter @coauthor/web add -E @tiptap/react@3.35.1 yjs@13.6.33 @coauthor/editor@workspace:*`. Expected: install succeeds, and `pnpm why @tiptap/y-tiptap` shows only 3.3.1. Otherwise stop (Global Constraints).
- [ ] **Step 2: Write the failing test** `editor-extensions.test.ts`:
  - `test('builds the content schema')`: `getSchema(editorExtensions(new Y.Doc()))` has the same node names and mark names as `contentSchema` (compare `Object.keys(schema.nodes)` sorted, and the same for `schema.marks`).
  - `test('adds no node, mark or attribute')`: for every node and mark in `contentSchema`, the attribute names are equal in both schemas.
- [ ] **Step 3: Run it.** `pnpm --filter @coauthor/editor test -- editor-extensions`. Expected: FAIL, `editorExtensions` is not exported.
- [ ] **Step 4: Implement.** `editorExtensions(doc)` returns `[...contentExtensions, Collaboration.configure({ document: doc, field: CONTENT_FIELD })]`. Add a doc comment saying it isn't a schema change (no version bump) and that undo comes from the binding. Export it from `index.ts`.
- [ ] **Step 5: Run it.** Same command. Expected: PASS. Also `pnpm --filter @coauthor/editor typecheck`.
- [ ] **Step 6: Commit** `feat(editor): editor extensions with the Yjs binding`, with `package.json` files and the lockfile.

### Task 2: Convergence and undo through two editors

**Files:**

- Create: `apps/web/src/editor/convergence.test.ts`

**Interfaces:**

- Consumes: `editorExtensions` (Task 1). `Editor` from `@tiptap/react` (re-exported from core).

- [ ] **Step 1: Write the tests.** A helper `twoEditors()` builds two `Y.Doc`s, and two `new Editor({ element: document.createElement('div'), extensions: editorExtensions(doc) })` (destroy both in `afterEach`).
  - `test('edits converge whatever order the updates arrive in')`:
    - editor A inserts `Alpha` and B inserts `Beta`, each on its own doc;
    - collect each doc's updates (`doc.on('update')`) and apply A's to B and B's to A;
    - then repeat on a fresh pair with the updates applied in reverse order;
    - in both runs, `Y.encodeStateAsUpdate` sides end equal (compare `Y.encodeStateVector` and `getXmlFragment(CONTENT_FIELD).toJSON()`), and `editorA.getJSON()` deep-equals `editorB.getJSON()`.
  - `test('undo removes only local changes')`:
    - A types `mine`;
    - a remote update from B inserting `theirs` is applied to A's doc;
    - `editorA.commands.undo()`;
    - A's text contains `theirs` and not `mine`.
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web test -- convergence`. Expected: PASS. These pin Task 1's behavior, so a failure means Task 1 or the binding needs fixing, not the test.
- [ ] **Step 3: Commit** `test(web): two editors converge and undo stays local`.

### Task 3: Content session and its hook

**Files:**

- Create: `apps/web/src/editor/content-session.ts`, `apps/web/src/editor/content-session.test.ts`, `apps/web/src/editor/use-content-session.ts`, `apps/web/src/editor/use-content-session.test.tsx`

**Interfaces:**

- Consumes: `attachPersistence` (`@coauthor/editor/persistence`), `LocalDatabase` (`@coauthor/sync`), `Uuid` (`@coauthor/shared`).
- Produces:

  ```ts
  type ContentSession = { readonly doc: Y.Doc; readonly loaded: Promise<void>; close(): void };
  function openContentSession(db: LocalDatabase, documentId: Uuid): ContentSession;
  type ContentState =
    { status: 'loading' } | { status: 'loaded'; doc: Y.Doc } | { status: 'failed' };
  function useContentSession(db: LocalDatabase, documentId: Uuid): ContentState;
  ```

- [ ] **Step 1: Write the failing tests**, with `fake-indexeddb/auto` and `testDatabase()`:
  - `content-session.test.ts`:
    - `'restores what an earlier session wrote'`: session 1 loads and inserts text into `doc.getXmlFragment(CONTENT_FIELD)`, then closes. Session 2's `loaded` resolves with the same fragment JSON.
    - `'close is idempotent'`: calling `close()` twice doesn't throw.
    - `'closing before load rejects loaded'`: `close()` right after open, and `await expect(loaded).rejects.toThrow()`. Add a process-level `unhandledRejection` spy, which stays uncalled.
    - `'close destroys the doc after detaching'`: after `close()`, `doc.isDestroyed` is true, and opening a new session still restores everything written before the close.
  - `use-content-session.test.tsx` (`renderHook`):
    - status goes `loading` → `loaded`;
    - unmounting closes the session (the returned doc `isDestroyed`);
    - changing `documentId` gives a different doc and destroys the old one;
    - when persistence rejects, status is `failed`. Close the database first (`db.close()`), so loading fails.
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web test -- content-session`. Expected: FAIL, module missing.
- [ ] **Step 3: Implement `openContentSession`** in `content-session.ts`.
  - `loaded` is `attachPersistence(db, doc, documentId).whenSynced`.
  - `close()` awaits nothing. It calls `handle.detach()`, then `doc.destroy()`, and is guarded by a flag.
- [ ] **Step 4: Implement `useContentSession`.** An effect keyed on `[db, documentId]` opens a session. It sets state from `loaded`, ignoring results after cleanup, and closes on cleanup.
- [ ] **Step 5: Run them.** Same command. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): content session over local persistence`.

### Task 4: This user's own role

**Files:**

- Create: `apps/web/src/editor/use-own-role.ts`, `apps/web/src/editor/use-own-role.test.tsx`

**Interfaces:**

- Produces: `useOwnRole(db: LocalDatabase, documentId: Uuid, userId: Uuid): Role | null | undefined`.
  - `undefined` while loading.
  - `null` when there is no live grant.
  - `Role` is `'viewer' | 'commenter' | 'editor' | 'owner'`, imported from `@coauthor/shared` (`packages/shared/src/rows.ts`).

- [ ] **Step 1: Write the failing tests** (`renderHook`; grants written with `db.accessGrants.put`, using the record shape in `packages/sync/src/testing.ts`'s `seedGrant` as the model):
  - returns `'owner'` after `createDocument`, with the user bound by `bindUser`;
  - returns `'viewer'` for a viewer grant;
  - returns `null` with no grant, and `null` when the grant has `revokedAt` set;
  - ignores another user's grant on the same document;
  - **re-renders** when the grant's role changes from `editor` to `viewer` (live).
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web test -- use-own-role`. Expected: FAIL.
- [ ] **Step 3: Implement.** `useLiveQuery` on `db.accessGrants.get(['document', documentId, 'user', userId])`, mapped to `role` or `null`. A comment carries the design's V2 note: one function to replace when group grants arrive.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): read this user's role on a document`.

### Task 5: Phone menu button shared by the shell

**Files:**

- Create: `apps/web/src/shell/PhoneMenuButton.tsx`
- Modify: `apps/web/src/shell/PhoneNavigation.tsx`, `apps/web/src/router.ts`
- Test: `apps/web/src/shell/AppShell.test.tsx` (add cases)

**Interfaces:**

- Produces:
  - `PhoneMenuButton(): JSX.Element`. It renders the existing menu button (same class, `aria-expanded`, `aria-controls`, `Open navigation` label) from a context `PhoneNavigation` provides. Outside `PhoneNavigation` it renders nothing.
  - `StaticDataRouteOption.ownTopBar?: boolean` (module augmentation in `router.ts`). A route with `staticData: { ownTopBar: true }` gets no shell top bar on phones.

- [ ] **Step 1: Write the failing tests** in `AppShell.test.tsx`, at phone width. Each test mounts a small router with a test route that sets `staticData: { ownTopBar: true }` and renders `<PhoneMenuButton />`; check how the file builds its routers and reuse that.
  - On such a route there is exactly one `Open navigation` button and no `coauthor` brand text in a header.
  - Pressing it opens the drawer, and Escape closes it and returns focus to that button.
  - The existing phone tests (the top bar on the list route) still pass unchanged.
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web test -- AppShell`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement.**
  - In `PhoneNavigation`, move the button's props (open state, toggle, drawer ID, button ref) into a context and render `<PhoneMenuButton />` in its own top bar.
  - Read `useMatches()` and omit the `<header className="app-top-bar">` when any match has `staticData.ownTopBar`.
  - Focus return keeps using the same ref.
- [ ] **Step 4: Run them.** Expected: PASS, with all of `AppShell.test.tsx` and `layout.test.tsx` green.
- [ ] **Step 5: Commit** `feat(web): routes can draw the phone top bar themselves`.

### Task 6: The content editor

**Files:**

- Create: `apps/web/src/editor/ContentEditor.tsx`, `apps/web/src/editor/ContentEditor.css`, `apps/web/src/editor/ContentEditor.test.tsx`

**Interfaces:**

- Consumes: `editorExtensions` (Task 1).
- Produces:

  ```ts
  function ContentEditor(props: {
    doc: Y.Doc;
    editable: boolean;
    label: string; // the editor's accessible name: the display title
    onContentError: () => void;
    onReady?: (editor: Editor) => void; // lets the title field's Enter focus the editor
  }): JSX.Element;
  ```

- [ ] **Step 1: Write the failing tests** (render with a fresh `Y.Doc`; the editable area is `getByRole('textbox', { name: label })`):
  - `'renders the doc's content'`: a fragment prefilled with a paragraph `Hello` shows `Hello`.
  - `'typing writes to the doc'`: `editor.commands.insertContent('Hi')` via `onReady`, and the fragment's text includes `Hi`.
  - `'read-only when not editable'`: `contenteditable="false"`, and changing the prop from `true` to `false` updates it without remounting.
  - `'content it cannot parse locks the editor and keeps the doc'`. **(Review Focus 4.)**
    - Mount editable on a doc whose fragment holds a paragraph.
    - Then apply an update that inserts `new Y.XmlElement('callout')` (made on a second doc that shares state) to the mounted doc.
    - `onContentError` is called once, and the editor is `contenteditable="false"`.
    - `Y.encodeStateVector(doc)` and the fragment's `toJSON()` still contain the callout, so nothing was deleted.
  - `'unknown content on load also locks'`: same as above, but the callout is in the doc before mount.
  - `'undo shortcut is the Yjs one'`: `Mod-z` after typing removes the typed text.
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web test -- ContentEditor`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Call `useEditor({ extensions: editorExtensions(doc), editable, enableContentCheck: true, onContentError, … }, [doc])`, with an effect calling `editor.setEditable(editable)`. `onContentError` calls `editor.setEditable(false)` and the prop. It keeps the editor locked while mounted, even if `editable` changes.
  - Check whether Collaboration 3.35.1 needs `disableCollaboration()` for the "doc unchanged" test to hold. Call it only if needed, never anything that clears content.
  - Set `editorProps.attributes` `aria-label={label}` and `role="textbox"`, `aria-multiline="true"`.
- [ ] **Step 4: Style the page** in `ContentEditor.css`, using the Global Constraints values:
  - the `<article className="document-page">`, its phone variant at `max-width: 767px`;
  - content styles for headings, lists, checklists, code, code block, blockquote and horizontal rule, with theme properties only.
- [ ] **Step 5: Run them.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): the content editor with the content check`.

### Task 7: The title field

**Files:**

- Create: `apps/web/src/editor/TitleField.tsx`, `apps/web/src/editor/TitleField.css`, `apps/web/src/editor/TitleField.test.tsx`

**Interfaces:**

- Consumes: `renameDocument(db, id, title)` (`@coauthor/sync`), `displayTitle` (`apps/web/src/documents/display-title.ts`).
- Produces:

  ```ts
  function TitleField(props: {
    db: LocalDatabase;
    documentId: Uuid;
    title: string; // the row's current title
    editable: boolean;
    onEnter?: () => void;
  }): JSX.Element;
  export const RENAME_DELAY_MS = 500;
  ```

- [ ] **Step 1: Write the failing tests.** Use fake timers for the delay; the database is `testDatabase()` with `bindUser`, and the document comes from `createDocument`.
  - **Editable:** an `<input>` named `Title`, placeholder `Untitled document`, `maxLength` 500, and value `title`.
  - **Typing, then 500 ms:** typing `Plan` and advancing 499 ms writes nothing. At 500 ms the row's title is `Plan`, with exactly one `document.update` outbox entry besides the `document.create`.
  - **Blur flushes at once,** and so does Enter, which also calls `onEnter`.
  - **Unmounting within 500 ms flushes.** **(Review Focus 1.)**
  - **A pulled rename** (the `title` prop changes) shows when the input isn't focused, and doesn't replace the typed value while it is.
  - **A 600-character paste** leaves a 500-character value and stores 500 characters. **(Review Focus 5.)**
  - **Read-only:** an `<h1>` with `displayTitle(title)`, and no input.
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web test -- TitleField`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Local `value` state, synced from `title` while not focused.
  - A timer for the delay, cleared on each change. A `flush()` writes if `value !== title`, and runs from the timer, blur, Enter and the unmount cleanup.
  - Slice to 500 before writing, since `maxLength` doesn't limit programmatic values.
  - On a rename error, `console.warn` and keep the value.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the document title field`.

### Task 8: Banner, header, screen and the route

**Files:**

- Create: `apps/web/src/editor/DocumentBanner.tsx`, `DocumentBanner.css`, `DocumentHeader.tsx`, `DocumentHeader.css`, `DocumentScreen.tsx`, `DocumentScreen.css`, `DocumentScreen.test.tsx` (all in `apps/web/src/editor/`)
- Modify: `apps/web/src/routes/_signed-in/documents.$documentId.tsx`
- Test: `apps/web/src/editor/DocumentRoute.test.tsx` (through `renderApp`)

**Interfaces:**

- Consumes: Tasks 3–7.
- Produces:
  - `DocumentBanner({ kind }: { kind: 'viewer' | 'commenter' | 'outdated' })`: a ply `alert` with the icon and exact copy.
  - `DocumentHeader({ children })`: the glass header. On phones it puts `PhoneMenuButton` first.
  - `DocumentScreen({ db, document, role }: { db: LocalDatabase; document: DocumentRecord; role: Role | null })`.

- [ ] **Step 1: Write the failing route tests** in `DocumentRoute.test.tsx`, with `renderApp(db, '/documents/<id>')` after `bindUser`:
  - **A new document** (`createDocument`) shows an editable title input and an editable editor, with no banner.
  - **Typed text survives reopening:** insert text through the editor, navigate to `/`, then back, and the text is there.
  - **Commenter and viewer:** a read-only editor, an `<h1>` title, and their exact banner text. Editor and owner get no banner. No grant gives read-only with no banner.
  - **Role lowered while open** (the grant updated to `viewer`): the editor becomes `contenteditable="false"` and the viewer banner appears. **(Review Focus 3.)**
  - **Straight from document A to B** via `router.navigate`: B's content shows, A's doc is destroyed, and B's fragment never contains A's text. **(Review Focus 2.)**
  - **States:**
    - the skeleton (an element with `aria-busy="true"` on the page) shows before content loads;
    - the missing-document copy shows for an unknown ID and for a purged row;
    - the failed-load copy shows when persistence rejects.
  - **Trashed document:** the owner sees it read-only with no banner; a non-owner sees `This document is in Trash.` and no editor.
  - **Removal while open:** in one transaction, delete the row and call `clearPersistence`, as a pull would. The missing-document copy replaces the editor, and nothing is logged to `console.error`.
  - **Content check:** a doc holding an unknown node shows the outdated banner above any read-only banner.
  - **Phone (375 px):**
    - one `Open navigation` button, inside the document header;
    - the page has no border;
    - pressing the button opens the drawer, which shows the rail.
- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web test -- DocumentRoute`. Expected: FAIL.
- [ ] **Step 3: Implement `DocumentBanner` and `DocumentHeader`.** Order the banners outdated first, then read-only. Banners span the page's width. On phones the header title truncates with an ellipsis.
- [ ] **Step 4: Implement `DocumentScreen`.**
  - Editable means `role` is `owner` or `editor`, and the document isn't trashed.
  - It holds an `outdated` state set by `ContentEditor`'s `onContentError`.
  - `useContentSession`: `loading` shows skeleton lines inside the page with `aria-busy="true"`, and `failed` shows the failed-load copy.
  - `TitleField`'s `onEnter` focuses the editor (`editor.commands.focus('start')`, via `onReady`).
- [ ] **Step 5: Replace the route component.**
  - Keep the path and the row query.
  - Add `staticData: { ownTopBar: true }`.
  - Read `userId` from `useRouteContext({ from: '/_signed-in' })`, and get the role from `useOwnRole`.
  - Render nothing while either is `undefined`. A missing or purged row shows the missing copy.
  - A trashed row with a role other than `owner` shows the trashed copy. Otherwise render `<DocumentScreen key={documentId} …/>`. The `key` makes a param change remount, and Review Focus 2 relies on it.
  - Delete the placeholder comment.
- [ ] **Step 6: Run them.** Expected: PASS. Then `pnpm --filter @coauthor/web build`. If `routeTree.gen.ts` changed, commit it.
- [ ] **Step 7: Commit** `feat(web): the document screen`.

### Task 9: Whole-branch check

- [ ] **Step 1:** Run `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: all pass. `pnpm test` includes the database tests, which need `pnpm supabase start`. Nothing in this task changes them, so run them anyway and expect them unchanged.
- [ ] **Step 2:** Run the app (`pnpm --filter @coauthor/web dev`), create a document, type, reload, and check the text and title are back. Check the phone width in the browser's device mode. Report what you saw. A failure here is a bug in an earlier task: fix it there and re-run.
- [ ] **Step 3:** Report:
  - what was built and which files changed;
  - the tests added;
  - that there is no migration to push;
  - the 2.3b items this leaves open (the status line, the provider, the outdated persistence and Update action, the server start script).
