# Share dialog, direct grants (task 2.4): design

Status: approved by the maintainer · 2026-12-09 · builder check answered 2026-12-09

This is task 2.4 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. "The design system" means `docs/superpowers/specs/2026-12-07-design-system-design.md`. Terms follow `GLOSSARY.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

The owner of a document can share it: find a person, give them a role, and see who has access. This is the last feature of milestone 2. With it, user A can share a document with user B as an editor, and task 2.5's two-browser test can run the milestone's "done when".

The maintainer chose (2026-12-09) to include the two document-list pieces that task 2.2 left "for 2.4": the row "⋯" menu, with Share as its first owner action, and the collaborators column with its avatar stack.

## Goals

- **Share dialog**: search people (`search_profiles`), add one with a role (`grant.set` through `shareDocument` in `packages/sync`), and list the document's collaborators.
- **Two ways in**, both owner only: a Share button in the document header, and Share in the list row's "⋯" menu.
- **Avatar and avatar stack** components (design system §6), used by the dialog and the list.
- **Collaborators column** in the All documents list.
- Phone layouts for all of it (design system §4.5).

## Non-goals

- Changing a role, revoking, transferring ownership, leaving (4.4). The dialog shows roles as text only.
- Invites (4.5), share links (4.6), the `allow_copies` toggle (4.11).
- Share for non-owners (4.4 opens the dialog to everyone, for Leave and viewing collaborators).
- Presence avatars in the header (4.1). The avatar component is built here; 4.1 uses it.
- Star, Archive, Make a copy, Move to trash in the row menu (4.7, 4.8, 4.11).
- The end-to-end test (2.5).

## Anti-goals

- Calling Supabase directly for the grant. `grant.set` goes through `shareDocument`, so it is in the outbox, works offline once the person is found, and syncs like every other metadata write.
- Putting search results into Dexie or the Zustand store, or Dexie data into the query cache (`CLAUDE.md`, data ownership).
- Computing a role in TypeScript. "Is owner" comes from the user's own grant row, as `useOwnRole` already does.
- A control that changes an existing collaborator's role. `grant.set` on an existing collaborator does exactly that, and that is 4.4's.

## Constraints

- No new dependencies: TanStack Query, Zustand, Lucide and ply are already installed.
- No migration and no content schema change. `search_profiles` and `grant.set` exist (migration `20261205000600_sharing.sql`; spec §6.2, §8).
- This is the app's first TanStack Query use, so it sets the pattern for online-only data (`apps/web/src/query-client.ts`).
- Styling through ply only, per `PLY.md`; custom CSS uses ply's and the theme's custom properties.

## Approaches

|                                     | Approach                                                                                                                                                                                  | Trade-off                                                                                                                                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chosen** (maintainer, 2026-12-09) | **One app-wide dialog opened through the UI store.** The signed-in layout mounts one `ShareDialog`; the UI store holds `shareDocumentId`. The header button and the row menu only set it. | One dialog and one code path; a list row or menu unmounting can't take the dialog with it; V2 can point the same dialog at a project. The dialog gets the database and user from context. |
| Rejected                            | **Each opener renders its own dialog** from local state.                                                                                                                                  | No store field, but two paths to one dialog, and a dialog inside a list row dies with the row or its menu.                                                                                |
| Rejected                            | **A URL search param** (`?share=<id>`).                                                                                                                                                   | Nobody needs a link that opens the Share dialog, and both the list and document routes would have to accept it.                                                                           |

## Design

### Opening and closing

- `UiState` gains `shareDocumentId: Uuid | null` and the actions `openShare(id)` and `closeShare()`. Nothing else about the document goes in the store.
- `ShareDialog` is mounted once inside `AppShell` (the `_signed-in` layout). It is a native `<dialog>` opened with `showModal()` while `shareDocumentId` is set.
- Closing: the close button, Escape, or a click on the backdrop **(call)**. Focus returns to what opened it: the header's Share button, or the row's "⋯" button (the menu item itself is gone by then).
- The dialog closes itself if, while open, the document leaves the device, is trashed (`deletedAt` set), or the user is no longer its owner (a pull can do any of these) **(call)**. The server rejects `grant.set` on a trashed document, so sharing one would only produce a rejected grant. For the same reason, the header's Share button and the row menu's Share item are hidden for a trashed document.
- Navigating to another route closes it **(call)**: the dialog belongs to the screen it was opened from.

### The dialog

Heading: `Share "{title}"` (`Untitled document` when blank). From top to bottom:

1. **Add people.** A search field labelled `Add people` (placeholder `Name or email`), and next to it a role `<select>`: Editor, Commenter, Viewer. The default is **Editor** **(call)**: it matches the milestone's path, and the owner changes it before adding.
2. **Results**, below the field, as a list. Each result shows avatar, display name and email:
   - not a collaborator (no grant, or a revoked one): an `Add` button, which calls `shareDocument(db, documentId, profileId, role)`;
   - already a collaborator: the text `Has access` instead of a button (no role change; see anti-goals);
   - a grant to them was rejected (`syncState: 'conflict'`): the text `Not saved` instead of a button **(call)**. `Add` would rewrite that row, which is the role-change path, and retrying or discarding a rejected change is 4.9's. The likely reasons (`invalid`, `forbidden`, `owner_rule`) would not change on a retry anyway.

   **One rule sorts grants**, shared by the results, the collaborators list and `readAllDocuments` **(call)**: a grant is a collaborator's when `revokedAt` is null and it is not rejected. A rejected grant is shown as `Not saved` in the dialog and nowhere else (not in the avatar stack). A revoked grant counts as no grant.

3. **Collaborators**: a heading `People with access` and a list from Dexie.

After an add: the search field clears and keeps focus, and a polite live region says `Added {name} as {role}` **(call)**. The added person appears in the collaborators list straight away, because `shareDocument` writes the grant to Dexie first.

### Search

- `useQuery` with key `['search_profiles', userId, query]` calling `supabase.rpc('search_profiles', { p_query })`. The query is the trimmed field value, debounced by about 250 ms **(call)**. It runs only when the query is non-empty and the device is online. Results stay fresh for about 30 seconds **(call)**.
- **The signed-in user's ID is part of the key** **(call)**. Results can include the searcher's co-users found by partial name, which another user on the same device may not see. Nothing clears the query cache on sign-out today, so the key keeps one user's results from ever being shown to the next. This is the pattern for every later online-only query. Clearing the whole cache on sign-out would be stronger, but it changes the auth files, which are outside this task's scope. It is left as a possible follow-up.
- The RPC returns snake_case JSON. It is converted to a `ProfileSearchResult` type (`id`, `displayName`, `email`, `avatarUrl`) with the same snake_case ↔ camelCase conversion `packages/sync` uses, not a second one **(call)**. The type lives in `packages/shared`.
- States, each shown under the field:
  - waiting for results: nothing for 300 ms, then `Searching…` (no spinner, as the design system asks for content);
  - no results: `No one found. People you haven't shared with yet are found by their full email address.` (`search_profiles` matches strangers only by exact email; spec §8);
  - error: `Couldn't search. Try again.`;
  - offline: the field and select are disabled, with `Connect to the internet to add people.` The collaborators list still shows.
  - online but without a valid session (`sessionStatus.hasSession` false, for instance an expired token whose refresh failed): the same disabled state, with `Sign in again to add people.` **(call)**. `search_profiles` refuses every call without a session, so `Try again` would mislead. The app's existing sign-in-again notice is where the user signs in again; the dialog only explains why search is off.
- Invites (4.5) do not exist yet, so an unknown email gets the no-results message, not an offer to invite.

### Collaborators list

- Every live grant on the document, read with `useLiveQuery`: the owner first, then everyone else by display name **(call)**. Each row: avatar, name (`You` for the signed-in user), email, and the role as text (`Owner`, `Editor`, `Commenter`, `Viewer`).
- A grant still waiting to sync shows `Waiting to sync` under the name **(call)**. A rejected grant (`syncState: 'conflict'`) shows `Not saved` in the danger color; its reason and actions are 4.9's **(call)**.
- **A person just added has no profile on the device yet.** Their profile arrives with the pull after the push (spec §6.4, rule 5). Until then, the dialog shows the name, email and avatar from the search result it was added from, held in the dialog's own component state and dropped when the dialog closes **(call)**. This is not a copy into another owner: nothing is stored, and Dexie's profile replaces it as soon as it arrives. Without either, the row shows `Unknown user` with the neutral avatar, as the glossary defines.

### Avatar

- Props: the profile (or `null` for missing), a size (small for the list, medium for the dialog) **(call)**.
- Shows `avatarUrl` as an image (`referrerpolicy="no-referrer"`, empty `alt` because the name is always shown or labelled beside it). If there is no URL, or the image fails to load (offline, for instance), it shows the person's initials.
- The initials' background is one of the eight preset colors, picked by a stable hash of the profile ID, so a person has the same color everywhere and 4.1's cursors can reuse it **(call)**. Text color and contrast follow the theme's tokens in both themes.
- A missing or tombstoned profile (decided by `deletedAt` or absence, never by name; spec §4.2) shows Lucide's `user` icon on a neutral background.
- Note for 6.1: the desktop CSP will need `img-src` for the OAuth providers' avatar hosts. Not part of this task.

### Avatar stack

- Up to three avatars, overlapping, then `+N` for the rest **(call)**.
- One accessible name for the whole stack: `Collaborators: Ana, Ben and 2 others`; the avatars inside are hidden from screen readers.

### Document list: collaborators column and row menu

- `readAllDocuments` also returns, per document, its **collaborators other than the owner**, since the owner already has a column **(call)**, sorted by name, and whether the signed-in user is its owner (`isOwner`, from their own live grant's role). It reads profiles for them the way it already reads the owner's.
- **Collaborators column**: the avatar stack; empty for an unshared document. Hidden on tablet and phone (design system §4.5 table).
- **Row "⋯" menu**, built on the existing `Menu` component, labelled `More actions for "{title}"`. Entries: `Open`, and `Share` for the owner only **(call: Open is in the design system's menu list and exists already, so every row gets a menu; Share is the first owner action)**. On phones the "⋯" stays, as the design system says.
- Clicking the "⋯" never opens the document (the row's own link does).

### Document header

- A `Share` button (Lucide `user-plus` and the word Share) for the owner only, decided by `useOwnRole`. On phones, an icon button whose accessible name stays `Share` (design system §4.5).
- Placed after the status line, where the design system puts it. Presence avatars (4.1) will go before it.

### Offline and sync

- The dialog opens offline and shows the collaborators from Dexie. Adding needs a search, so it needs a connection; once a person is found, the add itself is an outbox write and survives going offline.
- A document created offline can be shared before its create syncs: the outbox keeps order, so `document.create` is pushed before `grant.set`.

## Tests

All Vitest with React Testing Library, using `fake-indexeddb` for Dexie and the existing fake Supabase for the RPC (`apps/web/src/test/fake-supabase.ts`):

- `ShareDialog`: opens from the store; search states (waiting, results, none, error, offline, no session); `Not saved` for a rejected grant; the query key carries the user ID; closes on trash; `Add` writes a grant and an outbox entry and shows the added person; `Has access` for collaborators; the role select's value is the role written; the search-result name stands in until the profile arrives; closes when the user stops being owner or the document goes; focus returns to the opener.
- `Avatar`: image, initials on missing URL and on image error, stable color per ID, `Unknown user` icon for missing and tombstoned profiles.
- `AvatarStack`: overflow count and accessible name.
- `readAllDocuments`: collaborators exclude the owner and revoked grants; `isOwner`.
- `DocumentList`: the column and its hiding at tablet and phone widths; the row menu with and without Share.
- `DocumentHeader`: Share shown only to the owner and opens the dialog.

Playwright is 2.5's.

## Left to the builder

- File and component names within `apps/web/src`, and where the search hook lives.
- Visual details within the design system: spacing, avatar sizes in pixels, the overlap.
- How the debounce is written.
- How the dialog notices route changes.

## Maintainer actions

None: no migration, no dependency, no schema change.

## Follow-ups for later tasks (maintainer, 2026-12-09)

Found in 2.4's final review and handed on rather than fixed here:

- **4.7 (Lists):** on phones, the row menu's bottom sheet sits inside the row's stacking context (`.item-row-menu`, `z-index: 1`), so its backdrop doesn't dim the sticky top bar (`z-index: 10`). Tapping the bar still closes the menu. Fix it when 4.7 adds Star and Archive to the same menu, and check it in a browser.
- **4.9 (Rejected changes):** the owner can open Share on a document whose create was rejected, and every grant added there is rejected too. Hide Share (header button and row menu) until the create is retried or discarded.
- **2.5 (Skeleton end-to-end test):** add a Firefox run of "open the row menu, choose Share with the Space key, the dialog stays open". Firefox clicks the focused button on a Space keyup. Since 2.4 focuses the search field on opening, the risk is small, but it has only been reasoned about, not run.
