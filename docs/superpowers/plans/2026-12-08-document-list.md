# Document List and Create Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Slice task 2.2: the All documents list, read live from Dexie and sorted by last edited, with search, empty and loading states, and a New document button that creates through `packages/sync` and opens the new document.

**Architecture:**

- `apps/web/src/list/` holds the generic list parts the design system assigns to 2.2: `ItemRow`, `ListHeading` (with search), `ListEmpty`, `ListSkeleton`, and the last-edited formatter. They take what to show, not a document in particular, so V2's project rows reuse them.
- `apps/web/src/documents/` holds what is about documents: the All documents query (one async function over Dexie, wrapped in `useLiveQuery`), `DocumentList`, `NewDocumentButton` and its `useCreateDocument` hook.
- The route `_signed-in/index.tsx` puts them together. A minimal document route, `/documents/$documentId`, gives New document somewhere to go until task 2.3 replaces its component (question 2).
- `apps/web/src/sync/` adds the Supabase transport and starts the sync worker from `main.tsx` (question 1).

**Tech Stack:** React 19, TanStack Router (file-based), Dexie with `dexie-react-hooks`, `@coauthor/sync`, supabase-js, ply-css with the coauthor theme, `lucide-react`, Vitest + React Testing Library + `fake-indexeddb`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-07-design-system-design.md` (§3.6, §3.7, §4.2, §4.3, §4.5, §5, §6), slice task 2.2 in `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` §4, list rules in `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` §4.3 and §5, and the transport in `docs/superpowers/specs/2026-12-07-sync-worker-design.md` ("Approach").

## Questions for the maintainer

The plan assumes the recommended answer to each question. Under each one is what changes if you pick something else.

1. **Who starts the sync worker in the app?** `createSyncWorker` is in `packages/sync`, but `apps/web` never starts it. Until something starts it, a document created here stays on the device, and 2.3 can't connect to the server until the create has synced (spec §7.2).
   - **A (recommended): 2.2, as Task 6.** The sync worker design already says "the web app adds the transport in the task that first runs the worker (2.2)". Task 6 adds a Supabase transport and starts one worker in `main.tsx`. When `navigator.locks` is missing it doesn't start the worker and logs a warning, so the app still runs on plain `http://192.168.0.172:5173` for LAN phone testing, with syncing off there. Phone testing that includes syncing needs HTTPS on the LAN. That is a separate decision, because it needs a dev certificate or a new Vite plugin.
   - B: a separate task (2.2a) before 2.3. Drop Task 6.
   - C: task 2.3. Drop Task 6. 2.3 then grows by a transport and the worker's wiring.
2. **Where does New document go?** The document route belongs to task 2.3, so today there is nothing to navigate to.
   - **A (recommended): 2.2 adds the route file `routes/_signed-in/documents.$documentId.tsx` with a placeholder component.** The placeholder shows the title as `<h1>` and nothing else. 2.3 replaces the component and keeps the path. This lets New document and the row links work end to end now.
   - B: no navigation in 2.2. The new document appears at the top of the list and its row link is focused. Rows have no link until 2.3. Drop Task 4's route placeholder and Task 5's navigation.
3. **Where does New document go on desktop?** Design §4.2 puts it in the rail as a primary button, icon-only when collapsed. Task 2.1 left it out.
   - **A (recommended): in the rail on desktop and tablet, as designed.** On phones it is the "+" in the list header (§4.5), and the drawer's rail doesn't show it. It is also the empty state's action.
   - B: in the list header on every layout, and the rail stays as it is. Simpler, but differs from §4.2.

**The collapsed-rail issue from 2.1's review: 2.2 fixes it (Task 5).** This task adds both things that trigger it: a New document button in the rail (more rail content) and positioned content in `<main>` (each row's stretched link uses `position: relative`). The fix is to give the sticky rail `z-index: 20`, so its tooltips and the account popover paint above `<main>`, and below the phone drawer (30/31). Below 520 px of window height, the collapsed rail also scrolls (`overflow-y: auto`), so the Account button can't be pushed off screen. On those short windows, tooltips are clipped by the scrolling rail, but each control keeps its accessible name.

## Calls made in this plan (can be overruled)

- **Which documents All shows:** live (`deletedAt === null && purgedAt === null`) and not archived by this user (spec §5: "All (live, not archived)"). Every document row on the device is one the user can open.
- **Sorting:** by last edited (`contentEditedAt`), newest first. A document never edited on the server sorts by `createdAt` instead, so a new document goes to the top. Ties are broken by `id`, descending (UUIDv7 is time-ordered). Times are compared as `Date.parse` values, never as strings, because server and client format timestamps differently (`+00:00` vs `Z`, microseconds vs milliseconds).
- **The Last edited column** shows `Not edited yet` when `contentEditedAt` is null. It never shows the creation time, because the glossary defines last edited as the server's time.
- **Last edited format** (the value is accurate to about 15 minutes, so there are no relative times like "2 minutes ago"): today shows the time (`3:41 PM`), this year shows the month and day (`Dec 4`), and older shows the full date (`Dec 4, 2025`). Uses the browser locale through `Intl.DateTimeFormat`.
- **Owner:** `You` for the signed-in user, otherwise the owner's display name from a live profile, otherwise `Unknown user`.
- **New documents** are created with title `''`, and an empty or blank title shows as `Untitled document`. The server allows `''` (`documents.title` defaults to `''`).
- **Columns built now:** title with icon, owner, last edited, and an empty badge slot. Not built now:
  - The collaborators column needs the avatar stack, which is 2.4's.
  - The "⋯" row menu has no action until Share (2.4) and Star, Archive and Move to trash (4.7, 4.8) exist. The same rule as the rail applies: no control for something that doesn't exist yet. The task that adds the first action adds the menu.
- **Row markup:** a `<ul>` of `<li>` rows, not a `<table>`, because the phone layout turns each row into two lines. The visible column labels are `aria-hidden`. Each row carries its own visually hidden `Owner:` and `Last edited:` labels.
- **Search** filters the loaded list by title as the user types: trimmed, case-insensitive (`toLocaleLowerCase`), substring. The query is component state, not a URL search param. With no matches, the list shows the heading `No documents match "{query}"`. On phones, closing search clears the query.
- **Empty state line:** `Documents you create, and those shared with you, appear here.`, below the heading `Start your first document`.
- **A failed create** shows `Couldn't create a document. Try again.` in a `role="alert"` next to the button. If the device was signed out in another tab (`NotSignedInError`), it also calls `router.invalidate()`, so the route guard shows sign-in.

## Global Constraints

- **Branch:** `feat/document-list`, created from `main` (`git worktree add ../coauthor-document-list -b feat/document-list main`). Never commit to `main` or touch `production`.
- **Scope:** only `apps/web/src/` and the regenerated `apps/web/src/routeTree.gen.ts`. No dependency, migration, Dexie `version()` change, `packages/*` change or schema change. If a step seems to need one, stop and ask.
- **Never hand-edit `routeTree.gen.ts`.** Regenerate it with `pnpm --filter @coauthor/web build` after adding the route file, and commit the result.
- **Writes** go only through `createDocument` from `@coauthor/sync`. Reads go through `useLiveQuery`, and nothing is copied into Zustand or TanStack Query.
- **Breakpoints and layout:** `useLayout()` from `apps/web/src/shell/layout.ts`. Tests set the width with `installMatchMedia(false, width)`.
- **Touch targets** are at least 44 × 44 px, and rows on phones are at least 56 px tall.
- **Styling:** ply classes from `PLY.md` (`btn`, `btn-primary`, `btn-ghost`, `btn-icon`, `sr-only`, `text-secondary`, `text-tertiary`, `error`) and theme variables only. No hard-coded colors. Each component has its own `.css` file beside it. List heading 26 px, 600 weight. Rows and buttons 14 px; row titles 500 weight. Meta 13 px; column labels 12 px. Rows get a `--ply-bg-muted` background on hover with `--ply-radius-lg` corners. Skeleton bars use `--ply-bg-muted` and don't animate.
- **Icons:** `lucide-react`, stroke width 1.75, 18 px, `aria-hidden`. Document row: `FileText`. New document: `Plus`. Search: `Search`. Close search: `X`.
- **Copy (exact):**
  - List and labels: `All documents`, `New document`, `Search documents` (the search field's label and the phone search button's name), placeholder `Search`, `Close search`, column labels `Name`, `Owner`, `Last edited`.
  - Row values: `You`, `Unknown user`, `Untitled document`, `Not edited yet`.
  - Empty state: `Start your first document` and `Documents you create, and those shared with you, appear here.`
  - No matches: `No documents match "{query}"`.
  - Failed create: `Couldn't create a document. Try again.`
  - Use glossary words only: "document", never "file" or "doc"; "Last edited", never "modified".
- **Icon-only controls** (collapsed rail New document, phone "+", phone search) keep their words as the accessible name and show them as a tooltip on hover and keyboard focus.
- **Code style:** named exports, one component per file, no `any`, ESLint with no new warnings, Prettier clean.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test` passes in the worktree (with `pnpm supabase start` running for `packages/db-tests`), and `pnpm format:check` is clean.

## Review Focus

1. **A document whose owner's profile hasn't been pulled, or whose owner grant isn't on the device yet.** Expected: the row shows `Unknown user`, and the user's own documents show `You` even before their profile arrives. Task 1, tests `owner is You for the signed-in user` and `owner is Unknown user without a live profile or owner grant`.
2. **Server and client timestamps in different formats.** Expected: the list sorts by time, not by string. Task 1, test `sorts by time, not by string`.
3. **A document trashed, archived or purged (in this tab, another tab, or by a pull) while the list is open.** Expected: its row disappears without a reload, and a new document appears at the top. Task 4, test `the list follows the database live`.
4. **New document pressed twice quickly.** Expected: one document is created, and the app opens it. Task 5, test `a double press creates one document`.
5. **New document after this device was signed out in another tab.** Expected: no document is created, and the app goes to sign-in instead of the document. Task 5, test `a create without a signed-in user goes to sign-in`.

---

## File map

| File (under `apps/web/src/`)                                                  | Responsibility                                                           |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `documents/all-documents.ts`                                                  | `readAllDocuments`, `useAllDocuments`, `DocumentListItem`                |
| `list/last-edited.ts`                                                         | `formatLastEdited`                                                       |
| `list/ItemRow.tsx`, `ItemRow.css`                                             | One row: icon, link, owner, last edited, badge slot; two lines on phones |
| `list/ListHeading.tsx`, `ListHeading.css`                                     | `<h1>`, search form, action slot; search behind an icon on phones        |
| `list/ListEmpty.tsx`, `list/ListSkeleton.tsx`, `ListStates.css`               | Empty state; skeleton rows after 300 ms                                  |
| `documents/DocumentList.tsx`, `DocumentList.css`                              | Loading, empty, no matches, or the rows with column labels               |
| `routes/_signed-in/index.tsx` (modify)                                        | All documents: query, search state, heading, list                        |
| `documents/use-create-document.ts`, `documents/NewDocumentButton.tsx`, `.css` | Create, then navigate; pending and failure states                        |
| `routes/_signed-in/documents.$documentId.tsx`                                 | Placeholder document route (Task 4; 2.3 replaces it)                     |
| `shell/Rail.tsx`, `Rail.css`, `AppShell.tsx`, `AppShell.css` (modify)         | New document slot; the stacking and short-window fix                     |
| `sync/supabase-transport.ts`, `sync/start-sync.ts`, `main.tsx` (modify)       | Transport over the two RPCs; start one worker                            |

---

### Task 1: The All documents query

**Files:**

- Create: `apps/web/src/documents/all-documents.ts`
- Test: `apps/web/src/documents/all-documents.test.ts`

**Interfaces:**

- Produces:

  ```ts
  export type DocumentListItem = {
    id: Uuid;
    title: string; // as stored; '' is shown as "Untitled document" by the list
    ownerName: string; // 'You' | a display name | 'Unknown user'
    lastEdited: Timestamp | null; // contentEditedAt
  };
  export function readAllDocuments(db: LocalDatabase, userId: Uuid): Promise<DocumentListItem[]>;
  export function useAllDocuments(db: LocalDatabase, userId: Uuid): DocumentListItem[] | undefined; // undefined while loading
  ```

- `readAllDocuments` reads `db.documents` (filtered in memory: `null` can't be indexed), this user's `documentUserState` rows (`where('userId')`), the documents' grants (`where('[resourceType+resourceId]').anyOf(...)`, then `role === 'owner' && revokedAt === null`), and the owners' profiles (`bulkGet`). Sorted per "Calls made".

- [ ] **Step 1: Write the failing tests.** Use a `fake-indexeddb` database from `testDatabase()` with `bindUser(db, me)`. Create documents with `createDocument`. Put pulled rows (another owner, server timestamps) directly with `db.documents.put` / `db.accessGrants.put` / `db.profiles.put`.
  - `lists live documents, newest first`: three created documents come back in reverse creation order.
  - `leaves out trashed, purged and archived documents`: after `trashDocument(a)`, a put row with `purgedAt` set, and `setArchived(db, c, true)`, only `d` remains.
  - `sorts by last edited, falling back to created`: a document created yesterday with `contentEditedAt` set to an hour ago comes before one created two hours ago with none.
  - `sorts by time, not by string`: `contentEditedAt` values `'2026-12-08T10:00:00.5+00:00'` and `'2026-12-08T10:00:00.400Z'` come back with the `+00:00` row first.
  - `owner is You for the signed-in user`: with no profile rows at all.
  - `owner is Unknown user without a live profile or owner grant`: three pulled documents. One has another owner whose profile is live (`'Grace Hopper'`). One has an owner whose profile has `deletedAt` set. One has no owner grant on the device. Expected names: `Grace Hopper`, `Unknown user`, `Unknown user`.
  - `a revoked owner grant is not the owner`: an owner grant with `revokedAt` set and a live one for another user → the live one's name.

- [ ] **Step 2: Run them to see them fail**

  Run: `pnpm --filter @coauthor/web test -- src/documents/all-documents.test.ts`
  Expected: FAIL (`all-documents.ts` missing).

- [ ] **Step 3: Implement** `readAllDocuments` and `useAllDocuments` (`useLiveQuery(() => readAllDocuments(db, userId), [db, userId])`).

- [ ] **Step 4: Run them to see them pass** (same command). Expected: PASS.

- [ ] **Step 5: Commit**

  ```bash
  git add apps/web/src/documents
  git commit -m "feat(web): the All documents query"
  ```

---

### Task 2: Item row and the last-edited format

**Files:**

- Create: `apps/web/src/list/last-edited.ts`, `apps/web/src/list/ItemRow.tsx`, `apps/web/src/list/ItemRow.css`
- Test: `apps/web/src/list/last-edited.test.ts`, `apps/web/src/list/ItemRow.test.tsx`

**Interfaces:**

- Consumes: `useLayout()`.
- Produces:
  - `formatLastEdited(at: Timestamp | null, now: Date, locale?: string): string`
  - `ItemRow({ icon, link, owner, lastEdited, badge }: { icon: ReactNode; link: ReactNode; owner: string; lastEdited: string; badge?: ReactNode })`. It renders an `<li className="item-row" data-layout={phone ? 'phone' : 'wide'}>`. The `link` is the item's link, and its text is the title. The caller gives the link `className="item-row-link"`, whose `::after` covers the row, so the whole row opens the item. The row is at least 44 px tall, and at least 56 px on phones.
  - Desktop and tablet: one line with icon, link, owner, last edited and badge, in a CSS grid whose columns line up with `DocumentList`'s labels.
  - Phone: the title, then `{owner} · {lastEdited}` (the `·` is `aria-hidden`), then the badge.
  - Every layout has the visually hidden prefixes `Owner: ` and `Last edited: `.

- [ ] **Step 1: Write the failing tests**
  - `last-edited.test.ts`, with `locale 'en-US'` and `now = new Date(2026, 11, 8, 18, 0)`. Build inputs with local `Date` constructors and `toISOString()`, and match times with `/3:41\s?PM/u`, since newer ICU puts U+202F before PM:
    - `null is Not edited yet`
    - `today shows the time`: 15:41 the same day.
    - `this year shows the month and day`: Dec 4 → `Dec 4`.
    - `an older year shows the full date`: 2025-12-04 → `Dec 4, 2025`.
    - `a server timestamp with an offset is read correctly`: `'2026-12-08T15:41:00+00:00'`, checked against `new Date('2026-12-08T15:41:00Z')` formatted the same way.
  - `ItemRow.test.tsx`, rendering one row in a `<ul>` with a plain `<a href="/x" className="item-row-link">Plan</a>`:
    - `shows the title link, owner and last edited`: `getByRole('link', { name: 'Plan' })`; the row's text content includes `Owner: You` and `Last edited: Dec 4`.
    - `shows the badge slot`: a `badge` node renders inside the row.
    - `is two lines on phones`: at 375 the `li` has `data-layout="phone"` and its text includes `You · Dec 4`. At 1280 it has `data-layout="wide"` and no `·`.

- [ ] **Step 2: Run them to see them fail**

  Run: `pnpm --filter @coauthor/web test -- src/list`
  Expected: FAIL (modules missing).

- [ ] **Step 3: Implement** `formatLastEdited` (one `Intl.DateTimeFormat` per case; "today" and "this year" are compared in local time), `ItemRow` and its CSS.

- [ ] **Step 4: Run them to see them pass** (same command). Expected: PASS.

- [ ] **Step 5: Commit**

  ```bash
  git add apps/web/src/list
  git commit -m "feat(web): item row and last-edited format"
  ```

---

### Task 3: List heading with search

**Files:**

- Create: `apps/web/src/list/ListHeading.tsx`, `apps/web/src/list/ListHeading.css`
- Test: `apps/web/src/list/ListHeading.test.tsx`

**Interfaces:**

- Consumes: `useLayout()`.
- Produces: `ListHeading({ title, searchLabel, query, onQueryChange, action }: { title: string; searchLabel: string; query: string; onQueryChange: (query: string) => void; action?: ReactNode })`.
  - It renders a `<header className="list-heading">` with `<h1>{title}</h1>`, a `<form role="search">` whose submit does nothing, a visually hidden `<label>` with `searchLabel`, an `<input type="search" placeholder="Search">`, and `action` (the phone "+").
  - On phones, the form is replaced by an icon button named `searchLabel`. Pressing it shows the form across the header with a `Close search` icon button, and focuses the input. Close or Escape in the input hides the form, calls `onQueryChange('')`, and returns focus to the search button.

- [ ] **Step 1: Write the failing tests**
  - `has the heading and a search landmark`: `getByRole('heading', { level: 1, name: 'All documents' })`; `getByRole('search')` contains `getByRole('searchbox', { name: 'Search documents' })`.
  - `typing reports the query`: typing `pl` calls `onQueryChange` with `'p'` then `'pl'` (controlled by a test wrapper holding state).
  - `submitting search keeps the page`: `fireEvent.submit(getByRole('search'))` returns `false` (default prevented), and the field keeps its value.
  - `on phones search is behind an icon`: at 375 there is no searchbox; `button 'Search documents'` opens it, focused; `action` renders.
  - `closing search on a phone clears it`: open, type, then press `Close search` → `onQueryChange('')` was called last, no searchbox, focus on `Search documents`. The same with Escape in the field.

- [ ] **Step 2: Run them to see them fail**

  Run: `pnpm --filter @coauthor/web test -- src/list/ListHeading.test.tsx`
  Expected: FAIL.

- [ ] **Step 3: Implement** `ListHeading` and its CSS. The heading is 26 px and 600 weight. On wide layouts, the search field sits at the trailing end of the header row.

- [ ] **Step 4: Run them to see them pass.** Expected: PASS.

- [ ] **Step 5: Commit**

  ```bash
  git add apps/web/src/list/ListHeading.tsx apps/web/src/list/ListHeading.css apps/web/src/list/ListHeading.test.tsx
  git commit -m "feat(web): list heading with search"
  ```

---

### Task 4: Empty and loading states, and the All documents list

**Files:**

- Create: `apps/web/src/list/ListEmpty.tsx`, `apps/web/src/list/ListSkeleton.tsx`, `apps/web/src/list/ListStates.css`, `apps/web/src/documents/DocumentList.tsx`, `apps/web/src/documents/DocumentList.css`
- Create: `apps/web/src/routes/_signed-in/documents.$documentId.tsx`
- Modify: `apps/web/src/routes/_signed-in/index.tsx`, `apps/web/src/routeTree.gen.ts` (regenerated), `apps/web/src/shell/AppShell.test.tsx` (if it asserts the bare heading)
- Test: `apps/web/src/list/ListStates.test.tsx`, `apps/web/src/documents/DocumentList.test.tsx`, `apps/web/src/documents/AllDocuments.test.tsx`

**Interfaces:**

- Consumes: `useAllDocuments`, `DocumentListItem` (Task 1); `ItemRow`, `formatLastEdited` (Task 2); `ListHeading` (Task 3).
- Produces:
  - `ListEmpty({ heading, line, action }: { heading: string; line?: string; action?: ReactNode })`: an `<h2>`, a `text-secondary` line, then the action.
  - `ListSkeleton({ rows = 5, delayMs = 300 }: { rows?: number; delayMs?: number })`: nothing until `delayMs` has passed, then `rows` `aria-hidden` rows the size of an `ItemRow`.
  - `DocumentList({ items, query, emptyAction }: { items: DocumentListItem[] | undefined; query: string; emptyAction?: ReactNode })`. Its root has `aria-busy={items === undefined}`, and it shows exactly one of:
    - `undefined`: `ListSkeleton`
    - `[]`: `ListEmpty` with the All documents copy and `emptyAction`
    - no item matching `query`: `ListEmpty` with `No documents match "{query}"`
    - otherwise, on wide layouts, the `aria-hidden` column labels `Name`, `Owner`, `Last edited`, then `<ul aria-label="All documents">` of `ItemRow`s. Each row's link is a TanStack `Link` to `/documents/$documentId` with the title (or `Untitled document` when `title.trim() === ''`). Its last edited is `formatLastEdited(item.lastEdited, new Date())`.
  - `index.tsx`: reads `db` and `userId` from `useRouteContext({ from: '/_signed-in' })`, holds the query in `useState('')`, and renders `ListHeading` (`title 'All documents'`, `searchLabel 'Search documents'`) and `DocumentList`. Task 5 fills `action` and `emptyAction`.
  - Document route placeholder, `routes/_signed-in/documents.$documentId.tsx`, so row links have a target: `createFileRoute('/_signed-in/documents/$documentId')`. Its component reads the row with `useLiveQuery`. While loading it renders nothing. If the row is missing or purged, it shows `<p>This document isn't on this device.</p>`. Otherwise it shows `<h1>` with the title or `Untitled document`. A comment says task 2.3 replaces this component and keeps the path.

- [ ] **Step 1: Write the failing tests**
  - `ListStates.test.tsx`, with `vi.useFakeTimers()`:
    - `the skeleton waits 300 ms`: nothing rendered at 299 ms; rows present at 300 ms, all inside an `aria-hidden` element.
    - `the empty state shows its heading, line and action`.
  - `DocumentList.test.tsx`: render inside a memory router, because rows hold `Link`s:
    - `loading is busy and shows no rows`: `items={undefined}` → `aria-busy="true"`, no `listitem`.
    - `empty shows Start your first document`: `items={[]}` → `heading 'Start your first document'` and the line.
    - `search filters by title, ignoring case and spaces`: given items `Plan`, `Budget plan` and `Notes`, `query '  PLAN '` shows two rows.
    - `no match says so`: `query 'zebra'` → `heading 'No documents match "zebra"'`.
    - `a blank title is Untitled document`: an item titled `'   '` has the link `Untitled document`.
    - `rows link to their document`: the link's `href` is `/documents/{id}`.
  - `AllDocuments.test.tsx`, using `renderApp(db, '/')` after `bindUser`:
    - `shows the user's documents`: two created documents → two `listitem`s under `list 'All documents'`, newest first.
    - `the list follows the database live`:
      - Start with document `A`.
      - `createDocument(db, { title: 'B' })` → `B` appears first.
      - `trashDocument(db, A)` → `A` disappears.
      - `setArchived(db, B, true)` → the empty state appears.
    - `the heading stays All documents`: `heading level 1 'All documents'` is inside `main`.
    - `a row opens its document`: clicking a row's link goes to `/documents/{id}`, which shows `heading 'Untitled document'` for a document titled `''`.
    - `an unknown document id says so`: `renderApp(db, '/documents/' + uuidv7())` → `This document isn't on this device.`.

- [ ] **Step 2: Run them to see them fail**

  Run: `pnpm --filter @coauthor/web test -- src/list/ListStates.test.tsx src/documents`
  Expected: FAIL.

- [ ] **Step 3: Implement** the two states, `DocumentList`, their CSS, the `index.tsx` component and the document route placeholder. Then regenerate the route tree (`pnpm --filter @coauthor/web build`) so `Link` to `/documents/$documentId` typechecks.

- [ ] **Step 4: Run the web tests**

  Run: `pnpm --filter @coauthor/web test`
  Expected: PASS, including `AppShell.test.tsx` and `App.test.tsx`.

- [ ] **Step 5: Commit**

  ```bash
  git add apps/web/src/list apps/web/src/documents apps/web/src/routes apps/web/src/routeTree.gen.ts apps/web/src/shell/AppShell.test.tsx
  git commit -m "feat(web): All documents list with empty and loading states"
  ```

---

### Task 5: New document and the rail fix

**Files:**

- Create: `apps/web/src/documents/use-create-document.ts`, `apps/web/src/documents/NewDocumentButton.tsx`, `apps/web/src/documents/NewDocumentButton.css`
- Modify: `apps/web/src/shell/Rail.tsx`, `Rail.css`, `AppShell.tsx`, `AppShell.css`, `apps/web/src/shell/shell-css.test.ts`, `apps/web/src/routes/_signed-in/index.tsx`
- Test: `apps/web/src/documents/NewDocumentButton.test.tsx`

**Interfaces:**

- Consumes: `createDocument`, `NotSignedInError` from `@coauthor/sync`; Task 4's `index.tsx` slots.
- Produces:
  - `useCreateDocument(): { create: () => Promise<void>; pending: boolean; message: string | null }`.
    - It calls `createDocument(db, { title: '' })`, then `navigate({ to: '/documents/$documentId', params: { documentId } })`.
    - It ignores calls while `pending`. A ref guards this, not only state, so two presses in one tick create one document.
    - On error, it sets `message` to the failed-create copy and logs `console.warn('Creating a document failed', error)`. On `NotSignedInError`, it also calls `router.invalidate()`.
  - `NewDocumentButton({ iconOnly = false, appearance = 'primary' }: { iconOnly?: boolean; appearance?: 'primary' | 'ghost' })`. It renders a `<button type="button">` with `Plus` and `New document`: `btn btn-primary`, or `btn btn-ghost btn-icon` for `'ghost'`. With `iconOnly`, the words are `sr-only` and shown as a tooltip. It has `aria-disabled` while pending, and a `<p role="alert" className="error">` after it when `message !== null`.
  - `Rail` gains `newDocument?: ReactNode`, rendered between the brand and the links. `AppShell` passes `<NewDocumentButton iconOnly={collapsed} />` on desktop and tablet. The phone drawer passes nothing.
  - `index.tsx`: on phones, `action={<NewDocumentButton iconOnly appearance="ghost" />}`. On every layout, `emptyAction={<NewDocumentButton />}`.
  - CSS fix:
    - `.app-shell > .rail { z-index: 20; }`
    - `@media (max-height: 519px) { .rail[data-collapsed='true'] { overflow-y: auto; } }`
    - Comments say why: tooltips and the account popover paint above `<main>`, and on short windows the Account button stays reachable.

- [ ] **Step 1: Write the failing tests** in `NewDocumentButton.test.tsx`, using `renderApp(db, '/')` after `bindUser`:
  - `the rail's New document creates and opens the document`: click `button 'New document'` in `navigation 'Main'` → `router.state.location.pathname` is `/documents/{id}` for the one document in `db.documents`. Its title is `''`, and it has one `document.create` outbox entry and an owner grant. The page shows `heading 'Untitled document'`.
  - `the new document is first in the list`: with an older document present, create one, navigate back to `/` → the first row is `Untitled document`.
  - `collapsed, New document is icon-only with its name`: click `Collapse navigation` → `button 'New document'` is still found by name inside the nav.
  - `on a phone New document is the + in the list header`: at 375, `button 'New document'` is inside the `list-heading` header. Open navigation → the drawer's nav has no `New document`.
  - `the empty state offers New document`: with no documents, the empty state's `button 'New document'` creates one.
  - `a double press creates one document`: two `fireEvent.click` calls in one `act` → `db.documents.count()` is 1.
  - `a create without a signed-in user goes to sign-in`: `db.syncMeta.delete('userId')` after render, click → the location becomes `/sign-in`, `db.documents.count()` is 0, and `console.warn` was called with `'Creating a document failed'`.
  - `a failed create shows the alert`: `vi.spyOn(db.documents, 'add')` rejecting once → `alert` with `Couldn't create a document. Try again.` beside the rail's button; the location stays `/`; a second click creates the document.
- [ ] **Step 2: Add CSS tests** to `shell-css.test.ts` (it reads `Rail.css` and `AppShell.css` raw):
  - `the rail paints above the main area`: the `.app-shell > .rail` rule has `z-index: 20`.
  - `a short window lets the collapsed rail scroll`: a `max-height: 519px` media block sets `overflow-y: auto` on `.rail[data-collapsed='true']`.

- [ ] **Step 3: Run them to see them fail**

  Run: `pnpm --filter @coauthor/web test -- src/documents/NewDocumentButton.test.tsx src/shell/shell-css.test.ts`
  Expected: FAIL.

- [ ] **Step 4: Implement** the hook, the button and its CSS, the rail slot, the `index.tsx` slots, the route placeholder, and the CSS fix. Regenerate the route tree if the route file changed.

- [ ] **Step 5: Run the web tests**

  Run: `pnpm --filter @coauthor/web test`
  Expected: PASS.

- [ ] **Step 6: Commit**

  ```bash
  git add apps/web/src
  git commit -m "feat(web): New document and the rail stacking fix"
  ```

---

### Task 6: Start the sync worker (question 1, answer A)

**Files:**

- Create: `apps/web/src/sync/supabase-transport.ts`, `apps/web/src/sync/start-sync.ts`
- Modify: `apps/web/src/main.tsx`
- Test: `apps/web/src/sync/supabase-transport.test.ts`, `apps/web/src/sync/start-sync.test.ts`

**Interfaces:**

- Consumes: `createSyncWorker`, `SyncAuthError`, `SyncTransport`, `SyncWorker` from `@coauthor/sync`; `PushBatch`, `PushResults`, `PullResponse` from `@coauthor/shared`.
- Produces:
  - `createSupabaseTransport(supabase: SupabaseClient): SyncTransport`:
    - `push(batch)` calls `supabase.rpc('apply_mutations', { p_batch: batch })`.
    - `pull(cursor, limit)` calls `supabase.rpc('pull_changes', { p_cursor: cursor, p_limit: limit })`.
    - Before each call, if `supabase.auth.getSession()` has no session, it throws `SyncAuthError` without calling the RPC.
    - An RPC error with HTTP `status === 401`, or `code` `PGRST301`, `PGRST302` or `PGRST303`, becomes `SyncAuthError`. Any other error becomes `new Error(error.message)`.
    - `data` is returned as the RPC's typed result. The client has no generated types, so the result is cast, with a comment.
  - `startSync(db: LocalDatabase, supabase: SupabaseClient, options?: { locks?: Pick<LockManager, 'request'> | undefined }): SyncWorker | null`:
    - `locks` defaults to `navigator.locks`. When no lock manager is available, it calls `console.warn('Syncing is off: Web Locks need a secure context (HTTPS or localhost).')` and returns `null`.
    - Otherwise it creates the worker with `createSupabaseTransport`, calls `start()`, and returns it.
  - `main.tsx`: `const syncWorker = startSync(db, supabase);` after the database and client are created. `onSignedIn` also calls `void syncWorker?.syncNow();`, which clears a pause after sign-in.

- [ ] **Step 1: Write the failing tests**
  - `supabase-transport.test.ts`, with a small fake client (`rpc`, `auth.getSession` as `vi.fn`) cast through `unknown` to `SupabaseClient`, with a comment:
    - `push sends the batch to apply_mutations`: `rpc` was called with `('apply_mutations', { p_batch: batch })`, and the result is `data`.
    - `pull sends the cursor and limit to pull_changes`.
    - `no session is SyncAuthError without a request`: `rpc` not called.
    - `an expired token is SyncAuthError`: `{ error: { status: 401, code: 'PGRST303', message: 'JWT expired' } }` → rejects with `SyncAuthError`.
    - `other errors are plain errors`: `{ error: { status: 500, code: 'XX000', message: 'boom' } }` → rejects with an `Error` that is not `SyncAuthError`, with message `boom`.
  - `start-sync.test.ts`:
    - `without Web Locks syncing is off`: `startSync(db, fake, { locks: undefined })` returns `null` and warns once.
    - `with Web Locks the worker starts and runs`: with the grant-at-once lock manager from `packages/db-tests/src/sync-worker.test.ts`, `bindUser`, and one created document, `await worker.syncNow()` → `rpc` was called with `apply_mutations`. Call `await worker.stop()` after.

- [ ] **Step 2: Run them to see them fail**

  Run: `pnpm --filter @coauthor/web test -- src/sync`
  Expected: FAIL.

- [ ] **Step 3: Implement** the transport, `startSync`, and the two lines in `main.tsx`.

- [ ] **Step 4: Run the definition of done**

  Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` (with local Supabase running)
  Expected: all pass, with no new lint warnings.

- [ ] **Step 5: Check by hand.** Run `pnpm supabase start` and `pnpm --filter @coauthor/web dev`, sign in, and create a document. Within a few seconds its row in `documents` (local Postgres) exists, and the Dexie row's `syncState` is `'synced'`.

- [ ] **Step 6: Commit**

  ```bash
  git add apps/web/src/sync apps/web/src/main.tsx
  git commit -m "feat(web): start the sync worker with a Supabase transport"
  ```

---

## Finishing

Report per `CLAUDE.md`:

- What was built.
- Which files changed.
- Which tests were added.
- That no dependency was added, and there is no migration to push.

Before opening the PR, check the list by hand in `pnpm --filter @coauthor/web dev`:

- At 1280, 900 and 375 px, in both themes.
- The empty state, and the skeleton (throttle with DevTools' CPU slowdown).
- Search, including on a phone.
- New document from the rail, from the collapsed rail, and from the phone "+".
- On a short window (about 480 px tall), the collapsed rail's tooltips and the account menu.

Playwright isn't run: no Playwright flow covers this page yet (2.5 adds it).
