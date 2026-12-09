# Share dialog, direct grants (task 2.4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can share a document from the document header or the list row's "⋯" menu: search people, add one with a role, and see who has access. The list shows each document's collaborators.

**Architecture:** One `ShareDialog` mounted in `AppShell`, opened by `shareDocumentId` in the Zustand UI store. Search is the app's first TanStack Query hook, over `search_profiles`. Adding goes through `shareDocument` in `packages/sync` (Dexie + outbox). The collaborator list and the list's column read Dexie with `useLiveQuery`. Avatar and AvatarStack are shared components.

**Tech Stack:** React, TanStack Query 5, TanStack Router, Zustand, Dexie + `dexie-react-hooks`, ply-css, Lucide, Vitest + React Testing Library + `fake-indexeddb`.

**Spec:** `docs/superpowers/specs/2026-12-09-share-dialog-design.md` (read it with this plan; it holds the copy and the reasons).

## Global Constraints

- Work in `.claude/worktrees/share-dialog` on `feat/share-dialog`. Never commit to `main`.
- No new dependencies, no migration, no content schema change.
- Styling with ply only (`PLY.md`); custom CSS uses `--ply-*` and `--co-*` properties, never literal colors. Don't remove focus outlines or `sr-only` labels.
- Search results never go into Dexie or Zustand; Dexie rows never go into the query cache. The UI store holds only `shareDocumentId`.
- "Is owner" comes from the user's own grant row's `role`, never computed from other rows.
- Glossary words: collaborator, owner, role, Unknown user. Not "permission", "member", "remove".
- Named exports, one component per file, `strict` + `noUncheckedIndexedAccess`.
- Done means `pnpm typecheck && pnpm lint && pnpm test` pass from the repo root (database tests need `pnpm supabase start`).

## Review Focus

1. **Add pressed twice, or the same person added twice quickly:** one grant and one outbox entry. After the first add, the person's result turns to `Has access`. _(Task 6 test.)_
2. **Query cleared or changed before the debounce fires:** no RPC for the abandoned text, and no stale results under an empty field. _(Task 2 and Task 6 tests.)_
3. **The device goes offline with results on screen:** the field and select disable, results disappear, and the offline line shows. The collaborators list stays. _(Task 6 test.)_
4. **The owner's own profile is not on the device:** their row still says `You` / `Owner`. _(Task 7 test.)_
5. **A collaborator's profile is a tombstone, or missing:** `Unknown user` with the neutral avatar, both in the dialog and in the list's avatar stack label. _(Task 4 and Task 7 tests.)_

---

### Task 1: Online hook and search result type

**Files:**

- Create: `apps/web/src/net/use-online.ts`, `apps/web/src/net/use-online.test.tsx`
- Modify: `apps/web/src/editor/DocumentStatus.tsx` (delete its private `subscribeOnline`/`useOnline`, import the new one)
- Modify: `packages/shared/src/rows.ts` (add the search types next to `ProfileRow`)

**Interfaces:**

- Produces: `useOnline(): boolean` (same behavior as the private one today: `navigator.onLine`, `online`/`offline` events, `true` on the server snapshot).
- Produces: `ProfileSearchRow = { id: Uuid; display_name: string; email: string; avatar_url: string | null }` and `ProfileSearchResult = CamelKeys<ProfileSearchRow>`, exported from `@coauthor/shared`.

- [ ] **Step 1:** Write `use-online.test.tsx`: `test('follows the online and offline events')`. Stub `navigator.onLine` with `vi.spyOn(navigator, 'onLine', 'get')`, render a component showing `String(useOnline())`, fire `offline` on `window`, and expect `false`; then `online`, and expect `true`.
- [ ] **Step 2:** Run `pnpm --filter @coauthor/web test -- use-online`. Expected: FAIL (module not found).
- [ ] **Step 3:** Move the hook into `net/use-online.ts` (exported) and import it in `DocumentStatus.tsx`. Add the two types to `rows.ts`.
- [ ] **Step 4:** Run `pnpm --filter @coauthor/web test -- use-online DocumentStatus` and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `refactor(web): share the online hook; profile search types`.

### Task 2: Profile search query

**Files:**

- Create: `apps/web/src/sharing/profile-search.ts`, `apps/web/src/sharing/profile-search.test.tsx`
- Create: `apps/web/src/sharing/use-debounced-value.ts` (tested through `profile-search.test.tsx`)

**Interfaces:**

- Consumes: `ProfileSearchResult`, `toCamelKeys` (`@coauthor/shared`); `useOnline` (Task 1); `useHasSession` (`auth/session-status.ts`).
- Produces:
  - `SEARCH_DEBOUNCE_MS = 250`
  - `searchProfiles(supabase: SupabaseClient, query: string): Promise<ProfileSearchResult[]>`: calls `supabase.rpc('search_profiles', { p_query: query })`. Throws the error if there is one, and maps each row through `toCamelKeys`.
  - `profileSearchKey(userId: Uuid, query: string) => ['search_profiles', userId, query] as const`
  - `useProfileSearch(userId: Uuid, text: string): ProfileSearch`, where
    `type ProfileSearch = { availability: 'available' | 'offline' | 'no_session'; status: 'idle' | 'loading' | 'success' | 'error'; results: ProfileSearchResult[] }`.
    - The query is `useDebouncedValue(text.trim(), SEARCH_DEBOUNCE_MS)`.
    - `useQuery` options: `queryKey: profileSearchKey(...)`, `staleTime: 30_000`, `retry: false` (so an error shows at once; the user retypes to retry), and `enabled` only while available and the debounced query is non-empty.
    - The `supabase` client comes from `useRouteContext({ from: '__root__' })`.
    - `availability` is `'offline'` when `!useOnline()`, else `'no_session'` when `useHasSession() === false`, else `'available'`. `null` (not known yet) counts as available.
    - `status` is `'idle'` when the trimmed text is empty or the hook isn't available, and `results` is `[]` whenever status isn't `'success'`.
- `useDebouncedValue<T>(value: T, ms: number): T`.

- [ ] **Step 1:** Write tests with `vi.useFakeTimers()`. Render the hook in a `QueryClientProvider`, with a router context carrying `fakeSupabase()` (follow `renderApp`, or render a tiny component through it):
  - `test('searches the trimmed text after 250 ms, once')`: type `'  ana '`, advance 249 ms, and expect `rpc` not called. Advance 1 ms, and expect `rpc` called once with `('search_profiles', { p_query: 'ana' })`.
  - `test('text cleared before the debounce never searches')`: type `'an'`, then `''` within 250 ms, advance 1000 ms. Expect `rpc` not called and status `'idle'`.
  - `test('maps rows to camelCase')`: `rpc` resolves `{ data: [{ id, display_name: 'Ana', email: 'ana@x.io', avatar_url: null }], error: null }`. Expect results `[{ id, displayName: 'Ana', email: 'ana@x.io', avatarUrl: null }]`.
  - `test('an error is status error, without retrying')`: `rpc` resolves `{ data: null, error: new Error('x') }`. Expect status `'error'` and `rpc` called once.
  - `test('offline and no session do not search')`: with `navigator.onLine` false, availability is `'offline'` and there are no calls. With the session store's `hasSession: false`, availability is `'no_session'`.
  - `test('the key holds the user')`: `expect(profileSearchKey(u, 'a')).toEqual(['search_profiles', u, 'a'])`.
- [ ] **Step 2:** Run `pnpm --filter @coauthor/web test -- profile-search`. Expected: FAIL.
- [ ] **Step 3:** Implement the three exports and the debounce hook as above.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): profile search over search_profiles`.

### Task 3: Avatar

**Files:**

- Create: `apps/web/src/people/Avatar.tsx`, `apps/web/src/people/Avatar.css`, `apps/web/src/people/avatar-color.ts`, `apps/web/src/people/Avatar.test.tsx`

**Interfaces:**

- Consumes: `PRESET_COLORS`, `PresetColor` from `@coauthor/editor`.
- Produces:
  - `type AvatarPerson = { id: Uuid; displayName: string; avatarUrl: string | null }`
  - `avatarColor(id: Uuid): PresetColor`: FNV-1a 32-bit over the ID string, modulo 8, indexing `PRESET_COLORS`.
  - `initials(displayName: string): string`: the first letters (by code point, `Array.from`) of the first and last whitespace-separated words, uppercased with `toLocaleUpperCase`. One word gives one letter, and an empty name gives `''`.
  - `<Avatar person={AvatarPerson | null} size={'small' | 'medium'} />`. `null` means Unknown user. Callers pass `null` for a missing profile or a tombstone (`deletedAt !== null`); this component never inspects names.

Rendering:

- **With `avatarUrl`:** an `<img alt="" referrerPolicy="no-referrer">`. On `error`, it switches to initials.
- **Initials:** a `<span>` with `data-color={avatarColor(id)}`. CSS sets the background to `var(--co-highlight-<name>)` and the text to `var(--co-page-color)`, one rule per preset.
- **`null`:** Lucide `User` on `var(--co-highlight-gray)`.
- The root is round (`border-radius: 50%`) and `aria-hidden="true"`: names are always shown or labelled beside it.

- [ ] **Step 1:** Write the tests:
  - `test('shows the picture without a referrer')`
  - `test('shows initials without a picture')`: `'Ana María López'` gives `AL`, and `'cher'` gives `C`.
  - `test('falls back to initials when the picture fails')`: `fireEvent.error(img)`.
  - `test('the same person gets the same color')`: `avatarColor(id)` is stable and is one of `PRESET_COLORS`. Also, over 64 `uuidv7()`s at least 4 different colors appear.
  - `test('an unknown user shows the neutral icon')`: `null` renders no `img` and no initials, and the root has `data-unknown`.
- [ ] **Step 2:** Run `pnpm --filter @coauthor/web test -- Avatar`. Expected: FAIL.
- [ ] **Step 3:** Implement as above. Sizes: small 24 px, medium 32 px.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): avatar`.

### Task 4: Collaborators on the device, and the avatar stack

**Files:**

- Create: `apps/web/src/sharing/collaborators.ts`, `apps/web/src/sharing/collaborators.test.ts`
- Create: `apps/web/src/people/AvatarStack.tsx`, `apps/web/src/people/AvatarStack.css`, `apps/web/src/people/AvatarStack.test.tsx`
- Modify: `apps/web/src/documents/all-documents.ts`, `apps/web/src/documents/all-documents.test.ts`

**Interfaces:**

- Consumes: `AvatarPerson`, `Avatar` (Task 3).
- Produces in `collaborators.ts`:
  - `isCollaboratorGrant(grant: AccessGrantRecord): boolean`: `revokedAt === null && syncState !== 'conflict'`. This is the one rule from the design ("One rule sorts grants").
  - `personFor(profile: ProfileRecord | undefined): AvatarPerson | null`: `null` when the profile is undefined or `deletedAt !== null`.
  - `type CollaboratorEntry = { principalId: Uuid; role: Role; person: AvatarPerson | null; email: string | null; syncState: SyncState }`
  - `readDocumentCollaborators(db, documentId): Promise<CollaboratorEntry[]>`
    - Includes every grant on the document with `revokedAt === null`, rejected ones included (the dialog shows `Not saved`).
    - Order: the owner first, then by `person.displayName` (`localeCompare`), unknown people last, ties by `principalId`.
  - `useDocumentCollaborators(db, documentId): CollaboratorEntry[] | undefined`. Guard against the previous document's result, as `useOwnRole` does.
- Produces in `all-documents.ts`: `DocumentListItem` gains:
  - `isOwner: boolean`: the user's own grant is live and its role is `'owner'`.
  - `collaborators: { id: Uuid; person: AvatarPerson | null }[]`: grants passing `isCollaboratorGrant`, minus the owner, sorted like above.
- Produces `<AvatarStack people={{ id: Uuid; person: AvatarPerson | null }[]} />`:
  - Renders nothing for an empty array.
  - Otherwise up to 3 small avatars, then `+N` (`aria-hidden`). The root is `role="img"` with `aria-label` from `stackLabel`.
- Produces `stackLabel(names: string[]): string`, with Unknown user as `'Unknown user'`:
  - 1 name: `Collaborators: Ana`
  - 2: `Collaborators: Ana and Ben`
  - 3: `Collaborators: Ana, Ben and Cara`
  - n ≥ 4: `Collaborators: Ana, Ben and {n-2} others`

- [ ] **Step 1:** Write `collaborators.test.ts` with `fake-indexeddb`, seeding through `apps/web/src/test/seed.ts` (`putDocument`, `putGrant`; put profiles with `db.profiles.put`):
  - `test('a revoked grant is not a collaborator; a rejected one is listed but is not a collaborator')`
  - `test('owner first, then by name, unknown last')`
  - `test('a tombstoned or missing profile is an unknown person')`
- [ ] **Step 2:** Add to `all-documents.test.ts`:
  - `test('collaborators exclude the owner, revoked and rejected grants')`
  - `test('isOwner follows the user\'s own live grant')`: owner gives `true`, editor gives `false`, revoked owner gives `false`.
- [ ] **Step 3:** Write `AvatarStack.test.tsx`:
  - `test('shows three and a count')`: 5 people give 3 avatars and `+2`.
  - `test('labels the whole stack')`: the four `stackLabel` cases above, with an unknown person named `Unknown user`.
  - `test('renders nothing without people')`
- [ ] **Step 4:** Run `pnpm --filter @coauthor/web test -- collaborators all-documents AvatarStack`. Expected: FAIL.
- [ ] **Step 5:** Implement. `readAllDocuments` already reads all grants on the live documents: reuse that read for both fields, and bulk-get every needed profile once.
- [ ] **Step 6:** Run again. Expected: PASS.
- [ ] **Step 7:** Commit: `feat(web): collaborators on the device and the avatar stack`.

### Task 5: The dialog frame, opened from the UI store

**Files:**

- Modify: `apps/web/src/ui-store.ts`, `apps/web/src/shell/AppShell.tsx`
- Modify: `apps/web/src/test/setup.ts`, only if jsdom 31 lacks `HTMLDialogElement.prototype.showModal`. If so, add a minimal polyfill that sets/removes `open` and dispatches `close`.
- Create: `apps/web/src/sharing/ShareDialog.tsx`, `apps/web/src/sharing/ShareDialog.css`, `apps/web/src/sharing/ShareDialog.test.tsx`

**Interfaces:**

- Produces in `ui-store.ts`: `UiState = { shareDocumentId: Uuid | null; openShare(id: Uuid): void; closeShare(): void }`. Update the file's comment to name this field.
- Produces `<ShareDialog />` (no props). It reads `db` and `userId` from `useRouteContext({ from: '/_signed-in' })` and the ID from the UI store, and `AppShell` renders it once, beside `main` in both layouts.
- Consumes: `useDocumentRow` (`editor/use-document-row.ts`), `useOwnRole` (`editor/use-own-role.ts`), `displayTitle` (`documents/display-title.ts`).

Behavior:

- **Opening:** while `shareDocumentId` is set, the `<dialog>` is open via `showModal()`. Its `aria-labelledby` points at the heading `Share "{displayTitle(title)}"`.
- **Closing:**
  - The header has a close button with accessible name `Close` (Lucide `X`).
  - Escape (the dialog's `cancel`/`close` event) and a click on the backdrop (the event target is the dialog element itself) both call `closeShare()`.
  - `closeShare()` runs when the document row is `null`, purged, or trashed, or the user's role isn't `'owner'`. Wait while either is still `undefined`.
  - It also runs when the router's pathname changes from the one at opening (`useRouterState({ select: (s) => s.location.pathname })`).
- **Focus:** on opening, remember `document.activeElement`. On closing, focus it if it is still connected. The row menu focuses its "⋯" button before calling `onSelect`, so this lands on the "⋯".
- **Phones:** add `data-layout="phone"`, and the CSS makes the dialog full-screen.
- **Body:** this task renders the heading and two empty `<section>`s labelled `Add people` and `People with access`. Tasks 6 and 7 fill them.

- [ ] **Step 1:** Write `ShareDialog.test.tsx` using `renderApp` and `bindUser`, opening by calling the UI store. Expose the store from `renderApp`'s result if needed: this test-helper change is in scope.
  - `test('opens with the document\'s title')`
  - `test('closes from the close button and from Escape')`
  - `test('closes when the document is trashed, purged or removed')`: use `trashDocument` and `db.documents.delete`.
  - `test('closes when the user is no longer the owner')`: rewrite the user's grant to `'editor'`.
  - `test('closes on navigation')`
  - `test('returns focus to what opened it')`
  - `test('is full-screen on phones')`: `installMatchMedia` for the phone query, and assert `data-layout="phone"`.
- [ ] **Step 2:** Run `pnpm --filter @coauthor/web test -- ShareDialog`. Expected: FAIL.
- [ ] **Step 3:** Implement the store fields, the dialog and the `AppShell` mount (and the polyfill if needed).
- [ ] **Step 4:** Run again, plus `AppShell`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): the share dialog, opened from the UI store`.

### Task 6: Add people

**Files:**

- Create: `apps/web/src/sharing/AddPeople.tsx`, `apps/web/src/sharing/AddPeople.test.tsx`
- Modify: `apps/web/src/sharing/ShareDialog.tsx`, `apps/web/src/sharing/ShareDialog.css`

**Interfaces:**

- Consumes: `useProfileSearch` (Task 2), `Avatar` (Task 3), `CollaboratorEntry` / `isCollaboratorGrant` logic (Task 4), and `shareDocument(db, id, principalId, role)` from `@coauthor/sync`.
- Produces: `<AddPeople db documentId userId collaborators={CollaboratorEntry[]} onAdded={(person: ProfileSearchResult, role: Exclude<Role,'owner'>) => void} />`. `ShareDialog` passes `useDocumentCollaborators`'s result and keeps `onAdded`'s people as stand-ins (Task 7 reads them).

Copy and behavior (exact strings from the spec):

- **Field and role:** a search field labelled `Add people` with placeholder `Name or email`. Beside it, a `<select>` labelled `Role` with options `Editor` (default), `Commenter`, `Viewer` and values `editor`, `commenter`, `viewer`.
- **Results:** a `<ul aria-label="Search results">`. Each item shows a medium avatar, the display name and the email, then one of:
  - `Add` (a button whose accessible name is `Add {displayName}`) when the person has no entry in `collaborators`;
  - `Has access` when their entry passes `isCollaboratorGrant`;
  - `Not saved` when their entry's `syncState` is `'conflict'`.
- **After Add:** call `shareDocument`, then `onAdded`. Clear the field and keep focus in it, and set a polite live region (`role="status"`) to `Added {displayName} as {role}` with the role lowercase. While the write is in flight, disable that `Add` button.
- **Status lines** under the field:
  - loading for more than 300 ms: `Searching…` (nothing before 300 ms);
  - success with no results: `No one found. People you haven't shared with yet are found by their full email address.`;
  - error: `Couldn't search. Try again.`;
  - offline: field and select disabled, `Connect to the internet to add people.`;
  - no session: field and select disabled, `Sign in again to add people.`
- Results show only while status is `'success'`.

- [ ] **Step 1:** Write `AddPeople.test.tsx`, rendered through `renderApp` with the dialog open and `rpc` stubbed per test:
  - `test('adds a person with the chosen role')`: pick `Commenter`, click `Add Ana`. Expect a grant row with role `'commenter'`, one outbox entry `grant.set`, the status `Added Ana as commenter`, an empty field, and the field focused.
  - `test('a collaborator shows Has access, a rejected grant Not saved')`
  - `test('the second click on Add writes nothing more')` (Review Focus 1): click `Add Ana` twice quickly. Expect one outbox entry, and that the result then reads `Has access`.
  - `test('Searching… only after 300 ms')`, with fake timers and a pending `rpc` promise.
  - `test('no results, and errors')`: check the two exact strings.
  - `test('offline mid-search hides results and disables adding')` (Review Focus 3): results are shown, then `offline` fires. Expect the field and select disabled, no `Search results` list, the offline line, and the `People with access` section still present.
  - `test('no session disables search')`: set `sessionStatus` `hasSession: false`.
  - `test('clearing the field clears the results')` (Review Focus 2).
- [ ] **Step 2:** Run `pnpm --filter @coauthor/web test -- AddPeople`. Expected: FAIL.
- [ ] **Step 3:** Implement, and mount it in the dialog's `Add people` section.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): add people in the share dialog`.

### Task 7: People with access

**Files:**

- Create: `apps/web/src/sharing/CollaboratorList.tsx`, `apps/web/src/sharing/CollaboratorList.test.tsx`
- Modify: `apps/web/src/sharing/ShareDialog.tsx`, `apps/web/src/sharing/ShareDialog.css`

**Interfaces:**

- Consumes: `CollaboratorEntry` (Task 4), `Avatar` (Task 3), and stand-ins `Map<Uuid, ProfileSearchResult>` from `ShareDialog` (Task 6's `onAdded`).
- Produces: `<CollaboratorList userId entries={CollaboratorEntry[]} standIns={ReadonlyMap<Uuid, ProfileSearchResult>} />`.

Behavior:

- **The list:** a heading `People with access`, then a `<ul>` of rows. Each row has a medium avatar, a name, an email and a role, in the entries' order.
- **Name:**
  - `You` when `principalId === userId`, whatever the profile;
  - else `person.displayName`;
  - else the stand-in's `displayName` (and its email and avatar);
  - else `Unknown user`, with a `null` avatar.
- **Role text:** `Owner`, `Editor`, `Commenter` or `Viewer`.
- **Under the name:** `Waiting to sync` when `syncState === 'pending'`. When it is `'conflict'`, `Not saved` in `var(--co-danger)`.
- **Stand-ins** live in `ShareDialog` state and are reset when the dialog closes.

- [ ] **Step 1:** Write the tests:
  - `test('the owner first, as You, even without their own profile')` (Review Focus 4)
  - `test('roles as text')`
  - `test('a just-added person shows their search name until the profile arrives')`: add through the dialog with no profile in Dexie, and see `Ana`. Then `db.profiles.put` Ana as `'Ana B.'`, and see `Ana B.`.
  - `test('without profile or stand-in: Unknown user')` (Review Focus 5): a tombstoned profile, and a missing one.
  - `test('Waiting to sync and Not saved')`
- [ ] **Step 2:** Run `pnpm --filter @coauthor/web test -- CollaboratorList`. Expected: FAIL.
- [ ] **Step 3:** Implement, and mount it in the dialog's second section.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): people with access in the share dialog`.

### Task 8: Share button in the document header

**Files:**

- Create: `apps/web/src/editor/ShareButton.tsx`, `apps/web/src/editor/ShareButton.css`, `apps/web/src/editor/ShareButton.test.tsx`
- Modify: `apps/web/src/editor/DocumentScreen.tsx` (render it after `DocumentStatus` inside `DocumentHeader`)

**Interfaces:**

- Consumes: `openShare` (Task 5).
- Produces: `<ShareButton documentId={Uuid} role={Role | null} trashed={boolean} />`. It renders nothing unless `role === 'owner' && !trashed`.
  - Elsewhere: a `<button>` with Lucide `UserPlus` and the text `Share`.
  - On phones: an icon-only button with `aria-label="Share"`.
  - Clicking calls `openShare(documentId)`.

- [ ] **Step 1:** Write the tests:
  - `test('only the owner sees Share')`: owner, editor, viewer, `null`.
  - `test('hidden on a trashed document')`
  - `test('opens the share dialog')`: through `renderApp` at `/documents/{id}`. The dialog heading appears, and closing returns focus to `Share`.
  - `test('icon-only on phones, still named Share')`
- [ ] **Step 2:** Run `pnpm --filter @coauthor/web test -- ShareButton`. Expected: FAIL.
- [ ] **Step 3:** Implement and wire it in `DocumentScreen`, passing `trashed={document.deletedAt !== null}`.
- [ ] **Step 4:** Run again, plus `DocumentScreen DocumentRoute`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): Share in the document header`.

### Task 9: The list's collaborators column and row menu

**Files:**

- Create: `apps/web/src/documents/DocumentRowMenu.tsx`, `apps/web/src/documents/DocumentRowMenu.test.tsx`
- Modify: `apps/web/src/list/ItemRow.tsx`, `apps/web/src/list/ItemRow.css`, `apps/web/src/list/ItemRow.test.tsx`
- Modify: `apps/web/src/documents/DocumentList.tsx`, `apps/web/src/documents/DocumentList.css`, `apps/web/src/documents/DocumentList.test.tsx`

**Interfaces:**

- Consumes: `DocumentListItem.isOwner` and `.collaborators` (Task 4), `AvatarStack` (Task 4), `Menu` / `MenuEntry` (`shell/Menu.tsx`), `openShare` (Task 5).
- Produces:
  - `ItemRow` gains optional slots `collaborators?: ReactNode` and `menu?: ReactNode`. `ItemRow` stays document-agnostic. The collaborators cell renders only on `desktop` (`useLayout()`), and the menu renders in every layout.
  - The menu sits above the stretched `.item-row-link` (`position: relative; z-index: 1`), so clicking it never follows the link.
  - `<DocumentRowMenu item={DocumentListItem} />`: `Menu` with `label={\`More actions for "${displayTitle(item.title)}"\`}`, Lucide `Ellipsis` as the button, and entries:
    - `Open`, which navigates to `/documents/$documentId`;
    - `Share`, which calls `openShare(item.id)` and is included only when `item.isOwner`.
- `DocumentList`: the column header row gains `Collaborators` on desktop, between Owner and Last edited, plus an empty trailing cell for the menu. Update the grid in `DocumentList.css` and `ItemRow.css` to match.

- [ ] **Step 1:** Write the tests:
  - `ItemRow.test.tsx`: `test('the collaborators cell shows on desktop only')` (tablet and phone via `installMatchMedia`), and `test('the menu shows in every layout')`.
  - `DocumentRowMenu.test.tsx`: `test('Open and, for the owner, Share')`, `test('no Share for a non-owner')`, and `test('Share opens the dialog and focus comes back to the "⋯"')` through `renderApp` at `/`.
  - `DocumentList.test.tsx`: `test('rows show their collaborators')`: a shared document's stack label is `Collaborators: Ben`, and an unshared document has no stack.
- [ ] **Step 2:** Run `pnpm --filter @coauthor/web test -- ItemRow DocumentRowMenu DocumentList`. Expected: FAIL.
- [ ] **Step 3:** Implement the slots, the menu and the column.
- [ ] **Step 4:** Run the same command, plus `list-css AllDocuments`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): collaborators column and row menu in the list`.

### Task 10: Whole-branch check

- [ ] **Step 1:** From the repo root, run `pnpm format`, then `pnpm typecheck && pnpm lint && pnpm test` (with `pnpm supabase start` running). Expected: all pass, with no new lint warnings.
- [ ] **Step 2:** Check the phone layout in the running app (`pnpm dev`, a 375 px viewport): the dialog is full-screen, the header's Share is icon-only, and the list rows keep their "⋯".
- [ ] **Step 3:** Commit any formatting changes: `chore(web): format`.
- [ ] **Step 4:** Report: what was built, the files changed, and the tests added. There is no migration to push.
