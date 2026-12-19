# Copies (task 4.11): design

Status: approved by the maintainer · 2026-12-18 · builder check done 2026-12-18

This is task 4.11 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It adds to the document screen (2.3, 4.3), the share dialog (2.4, 4.4–4.6, `docs/superpowers/specs/2026-12-09-share-dialog-design.md`) and the design system (`docs/superpowers/specs/2026-12-07-design-system-design.md`). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`; copying is its §2 "Copies" and §7.3. Terms follow `GLOSSARY.md` (a **copy** is a new, independent document; never "duplicate" or "fork").

**(call)** marks a decision the author made, not the maintainer.

## Intent

Someone reading a document can't start their own version of it today. This task lets anyone who can open a document make a copy: a new document they own, titled "Copy of {title}", holding the source's current content and nothing else (no history, no comments, no link back). The owner can turn copying off for others, worded so nobody mistakes it for protection: anyone who can read a document can select its text or screenshot it.

The same copy flow is reused by 5.3 ("Save your changes as a new document" when write access is lost offline), so it should be a function the screen calls, not logic inside a menu handler.

Most of the groundwork exists:

- `authorize_copy(p_source_id)` in `supabase/migrations/20261205000600_sharing.sql`, granted to `authenticated`.
- `createDocument(db, { title, allowCopies })` and `setAllowCopies(db, id, allowCopies)` in `packages/sync/src/documents.ts`.
- `prosemirrorJSONToYDoc` / `yXmlFragmentToProsemirrorJSON` in `@tiptap/y-tiptap`, already a dependency of `packages/editor`.
- `Menu` (`apps/web/src/shell/Menu.tsx`) with disabled items.

## Goals

- A "⋯" document menu in the header, after Share, holding **Make a copy**.
- Make a copy builds the copy on this device, saves it, creates its row, and opens it.
- The owner's "Let people with access make a copy" checkbox in the share dialog.
- Make a copy is visible but disabled, with its reason, whenever copying can't work.
- Works on phones (the header's "⋯" stays on every size, design system §4.4).

## Non-goals

- **Make a copy in the document list's row menu** (maintainer, 2026-12-18). You copy a document you're looking at; copying one never opened on this device would mean fetching its content first. The design system's row menu is changed to match (see "Design system change").
- Copying comments (spec §2, a call already made there).
- Copying from Trash (`authorize_copy` refuses: a trashed document isn't live).
- Copying offline (spec §2: copying requires being online).
- 5.3's "Save your changes as a new document". This task provides the function it will call.
- Uploading a copy that is never opened (5.8). Opening the copy right away covers it here.
- Other items in the "⋯" menu (Export is Milestone 7, Move to trash stays in lists per 4.8).
- Toasts (5.5).

## Anti-goals

- Wording `allow_copies` as protection anywhere (spec §1 anti-goal).
- A copy that silently loses content: from an app that doesn't know part of the content schema (ADR 0004), or from content that failed Tiptap's content check.
- An empty "Copy of …" left in the list when copying is interrupted.
- A copy carrying the source's Yjs history, so deleted text could be recovered from it.

## Constraints

- No migration, no dependency, no content schema change, no new Dexie version, no change to the collaboration server.
- Metadata writes only through `packages/sync`. Content only through the Yjs update path and `attachPersistence` (`packages/editor`); `y-dexie` is not imported elsewhere.
- The schema used to build the copy is the shared one from `packages/editor`.
- ply only, per `PLY.md`; no invented classes.

## Approaches

### Where Make a copy is (maintainer, 2026-12-18: A)

|               | Approach                           | Trade-off                                                                                                                                                                                |
| ------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Chosen** | **Only inside an open document.**  | Simple: the content is already loaded and synced. Departs from the design system's row menu.                                                                                             |
| B. Rejected   | **Also from the list's row menu.** | Matches the design system, but borrows the source's content through the content manager and waits for it to sync, with a "Copying…" state. Lets you copy a document you have never seen. |

### How it appears in the document (maintainer, 2026-12-18: "⋯" menu)

|            | Approach                            | Trade-off                                                                                              |
| ---------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Chosen** | **A "⋯" menu after Share.**         | Already in the design system (§4.4); takes little room on phones; gives later document actions a home. |
| Rejected   | **A visible "Make a copy" button.** | Easier to find, but crowds a header that's already full on phones, for a rare action.                  |

### How the copy is built (one sensible way, agreed 2026-12-18)

|            | Approach                                                             | Why                                                                                                                           |
| ---------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **On the client, content saved before the row (spec §7.3).**         | Matches the spec; an interrupted copy leaves only unreferenced content, never a visible empty document.                       |
| Rejected   | **Create the row, fill content when the copy's editor first opens.** | The JSON would wait in UI state (breaks single data ownership) and is lost if the tab closes.                                 |
| Rejected   | **Copy on the server.**                                              | Writes content outside the Yjs path and, unless rebuilt there, carries the source's history. The spec rebuilds on the client. |

## Design

### The "⋯" document menu

- A `DocumentMenu` component in `apps/web/src/editor/`, rendered as a child of `DocumentHeader` (its own file, taking children) after `ShareButton` in `DocumentScreen`, using `Menu` with the same button styling as the row menu (`btn btn-ghost btn-icon btn-sm`, Lucide `Ellipsis`). Label: `More actions for "{display title}"`.
- One entry: **Make a copy**.
- Shown for every role, including viewers and commenters. Hidden while the document is trashed (the owner opens it read-only in `DocumentScreen` with the Trash banner) and when the document's create was rejected (it isn't on the server, so `authorize_copy` can't pass) **(call)**.

### When Make a copy is enabled

Enabled only when all hold, checked in this order; the first that fails gives the reason shown:

| Condition                                                                   | Reason shown                           |
| --------------------------------------------------------------------------- | -------------------------------------- |
| The app isn't outdated (`useIsOutdated`) and the content check passed       | "Update the app to make a copy"        |
| The device is online and the content connection is `connected` and `synced` | "You need to be online to make a copy" |
| The local row says `allowCopies`, or the user is the owner                  | "The owner has turned off copying"     |
| No copy is already being made                                               | (item reads "Making a copy…")          |

The local `allowCopies` can be stale; the server's answer from `authorize_copy` decides (below).

`Menu` items have no place for a reason today. Add an optional `hint` to item entries: a second, muted line under the label, tied to the item with `aria-describedby` so screen readers read it **(call)**. Disabled items stay focusable, as `Menu` already does.

### The copy flow

A function in `apps/web/src/editor/` (e.g. `make-copy.ts`), taking the source's content `Y.Doc`, its title, and the dependencies it needs (`db`, the Supabase client), and returning the new document's ID. 5.3 will call it with the local state that the server refused.

1. Call `authorize_copy(sourceId)`. `false` → fail with "The owner has turned off copying" (or "You no longer have access to this document" if the row shows access is gone; builder's call on how finely to tell these apart). A network error → "Couldn't make a copy. Check your connection and try again."
2. Read the source's current content as ProseMirror JSON from its `Y.Doc` (`yXmlFragmentToProsemirrorJSON` on the content fragment). This includes the user's own edits not yet synced, as the spec says.
3. Build a fresh `Y.Doc` with `prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD)`.
4. Generate the new ID (UUIDv7). Encode the fresh doc's state as one update and save it with `saveContent(db, id, update)` (below), which resolves once the write is committed. Only the content doc is written: the copy has no comments.
5. Call `createDocument(db, { id, title })`, which enqueues `document.create` as today. `allowCopies` takes its default (`true`) **(call)**.
6. Navigate to the copy. Opening it connects it, so its content uploads once the create is applied (spec §7.2).

**Title:** `Copy of {displayTitle(title)}` ("Copy of Untitled document" for an untitled source) **(call)**, cut to the 500-character limit the `documents.title` check enforces. Cut on a code point boundary, not inside a surrogate pair.

**Failure after step 4:** the saved content has no row. Nothing shows it; it is small and is cleared by sign-out's `clearAllPersistence`. No extra cleanup **(call)**.

**While copying:** the item reads "Making a copy…" and is disabled; the screen's existing `sr-only` status announces "Making a copy". A second click can't start a second copy.

**Errors:** with no toasts until 5.5, a failure shows as a dismissible document banner (a new `DocumentBanner` kind, `copy-failed`, carrying the message) **(call)**. 5.5 decides whether it becomes a toast (slice plan, 5.5's row).

### `saveContent` in `packages/editor` (maintainer, 2026-12-18)

`attachPersistence` can't say when a save has finished: `whenSynced` means stored content has loaded, and `y-dexie` saves in the background with no promise to wait on. The content and the document row go to different Dexie tables, so IndexedDB doesn't order them either. Without a way to wait, the row could commit before the content, and an interrupted copy could leave an empty "Copy of …".

Add to `packages/editor/src/persistence.ts` (the only module that imports `y-dexie`) a function such as `saveContent(db, key, update): Promise<void>` that stores a Yjs update under a content key in the form `y-dexie` reads back, and resolves only once that write's transaction has committed. It's for content no doc has open yet (a new copy). Whether it writes through `y-dexie`'s API or its table directly is the builder's call, as long as `attachPersistence` on that key afterwards loads exactly that content. A `fake-indexeddb` test checks both: the write has committed when the promise resolves, and attaching later loads the content.

This is the one change to `packages/editor`; the content interface in CLAUDE.md ("Content persistence goes through the `packages/editor` interface") gains this function.

### `createDocument` takes an optional ID

`createDocument(db, { id?, title, allowCopies? })`: when `id` is given it's used instead of generating one. Needed so content can be saved before the row. A change to `packages/sync` that the copy needs; no new Dexie version (no shape change).

### The share dialog checkbox

- Owner only, below Share links in `OpenShareDialog` (Leave is shown only to non-owners, so the two never appear together).
- A plain checkbox, which ply styles without classes:

  ```
  [✓] Let people with access make a copy
      This only removes "Make a copy". Anyone who can open the document can still copy its text.
  ```

  The second line is the hint, tied with `aria-describedby`. (Maintainer, 2026-12-18.)

- Checked from the local row's `allowCopies` (`useLiveQuery`). Changing it calls `setAllowCopies`, immediately and offline too. It takes effect for others once it reaches the server: `authorize_copy` reads the server's value.
- A component of its own (e.g. `AllowCopies.tsx` in `apps/web/src/sharing/`).

### Design system change

In `docs/superpowers/specs/2026-12-07-design-system-design.md`:

- §6 Item row's row menu: remove "Make a copy" (maintainer, 2026-12-18).
- §4.4's "⋯" document menu: note that it holds Make a copy (4.11).
- The Milestone 4 table's 4.11 row: "Make a copy in the document's "⋯" menu".

Update the slice plan's 4.11 row with a pointer to this design.

## Tests

| What                                                                                                                                                                                                                          | Layer                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `saveContent`: committed when it resolves; `attachPersistence` then loads it                                                                                                                                                  | Vitest, `fake-indexeddb` (`packages/editor`)         |
| `createDocument` with a given ID                                                                                                                                                                                              | Vitest, `fake-indexeddb` (`packages/sync`)           |
| Copy flow: content matches the source's JSON; history isn't carried (a deleted word in the source isn't in the copy's update); content saved before the row; title cut at 500; refused and network-error paths create nothing | Vitest, `fake-indexeddb`, a stubbed `authorize_copy` |
| `DocumentMenu`: each disabled reason in order; "Making a copy…"; not shown in Trash or for a rejected create                                                                                                                  | Vitest + React Testing Library                       |
| `Menu` hint is read as the item's description                                                                                                                                                                                 | Vitest + React Testing Library                       |
| Share dialog checkbox: owner only, reflects the row, calls `setAllowCopies`; wording                                                                                                                                          | Vitest + React Testing Library                       |
| `authorize_copy`: already covered in `packages/db-tests` (check, add any missing case: viewer with copies off, owner with copies off, trashed)                                                                                | Integration, local Supabase                          |
| A viewer copies a shared document online and lands in the copy, which reaches the server; with copying turned off by the owner the viewer sees the reason                                                                     | Playwright, two browser contexts                     |

## Left to the builder

- How finely to word an `authorize_copy` refusal (copies off vs access gone), from what the local row shows.
- Exactly how the screen hands the open content `Y.Doc` to the copy flow (the lease's session).
- How "connected and synced" is read for the enabled check (the content connection state already carries `synced`).
- Where the content check's failure is read from (the editor's `contentError` handling).
