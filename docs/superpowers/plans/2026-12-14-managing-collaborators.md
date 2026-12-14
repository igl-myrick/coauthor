# Managing Collaborators Implementation Plan (task 4.4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** in the share dialog, the owner changes roles, revokes access and transfers ownership. Every collaborator can open the dialog to see who has access, and non-owners can leave after a confirmation that warns when content edits may be lost.

**Architecture:** all writes go through the existing `packages/sync` repository functions (`shareDocument`, `revokeAccess`, `transferOwnership`, `leaveDocument`). `OpenShareDialog` picks its mode from `useOwnRole`, and owner rows get a role `<select>` and a `Menu`. A new `ConfirmDialog` stacks on top for Make owner and Leave. The content manager gains `observe` (reads an open document's connection without opening one) and `discard` (closes an entry at once), which is how Leave judges its warning and drops the content it is about to clear.

**Tech Stack:** TypeScript, React, Dexie (`useLiveQuery` through `useKeyedLiveQuery`), Zustand (`ui-store`), TanStack Router, `@hocuspocus/provider`, ply, Lucide, Vitest, React Testing Library, `fake-indexeddb`.

**Spec:** `docs/superpowers/specs/2026-12-14-managing-collaborators-design.md` (approved 2026-12-14). Background: `docs/superpowers/specs/2026-12-09-share-dialog-design.md` (task 2.4).

## Global Constraints

- **Branch:** `feat/managing-collaborators` in the worktree `../coauthor-managing-collaborators`, from `main` at `e3b7d88`. Never commit to `main` or touch `production`.
- **Files:** only `apps/web/src/**`. Anything in `packages/*`, `apps/server` or `supabase/`: stop and ask.
- **Dependencies:** none added, removed or changed. No migration, no content schema change.
- **Writes:** only through `shareDocument`, `revokeAccess`, `transferOwnership` and `leaveDocument` from `@coauthor/sync`. Never Supabase directly.
- **Roles:** read only from `useOwnRole` (the user's own grant). No other role logic in TypeScript.
- **Words** (`GLOSSARY.md`): transfer, revoke, leave. Never "remove", "kick", "unshare" in UI copy or identifiers, except the spec's own sentence "it will be removed from this device".
- **Exact copy:**
  - role select label `Role for {name}`; options `Editor`, `Commenter`, `Viewer`
  - row menu label `More actions for {name}`; items `Make owner`, `Revoke access` (danger tone), in that order
  - live region: `{name} is now an editor` / `a commenter` / `a viewer`; `Revoked access for {name}`; `{name} is now the owner`
  - transfer: title `Make {name} the owner?`; body `{name} will be able to share, trash and delete this document. You'll become an editor, and only {name} can make you the owner again.`; buttons `Make owner`, `Cancel`
  - leave button `Leave document`; title `Leave "{title}"?`; body `You'll lose access to this document, and it will be removed from this device. The owner can share it with you again.`; warning `Some of your changes may not have reached the server yet. If you leave now, they may be lost.`; buttons `Leave`, `Cancel`
  - failures (this plan's call; the spec has none): `Couldn't change {name}'s role. Try again.`, `Couldn't revoke access for {name}. Try again.`, `Couldn't make {name} the owner. Try again.`
  - `{title}` is `displayTitle(document.title)`; `{name}` is the row's shown name (profile, else 2.4's search stand-in, else `Unknown user`)
- **Focus:** confirmations open with focus on `Cancel` and return focus to their opener, or to the share `<dialog>` element when the opener is gone.
- **Styling:** ply per `PLY.md` plus custom CSS on `--co-*` and ply variables only (danger = `var(--co-danger)`). Phone layout per design system §4.5.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` from the repo root with local Supabase running (`pnpm supabase start`; the content manager's live tests need it).

## Review Focus

1. **Escape in a confirmation closes only the confirmation.** The `ConfirmDialog` is a `<dialog>` nested in the share `<dialog>`. Its `cancel` must not also close the share dialog, and a click on its backdrop must not reach the share dialog's backdrop handler. Pinned in Task 3 (`Escape closes only the confirmation`).
2. **A write that throws** (no session in Dexie, the document pulled away mid-click): the select shows the stored role again, nothing is announced as done, and the failure is announced. Pinned in Task 4 (`a failed role change keeps the stored role and says so`).
3. **The role changes while the dialog is open**, from this device's transfer or another device's: the dialog switches mode without closing and without losing focus to `<body>`. Pinned in Task 5 (`switches to the read-only view after a transfer, focus on the dialog`).
4. **Leave with the document's content never loaded** (opened, then the share dialog opened before the lease settled) or already closed: `observe` returns `null`, and the warning shows for an editor rather than claiming safety. Pinned in Task 6 (`warns an editor when the connection can't be seen`).
5. **Revoking the last collaborator, or the last row in the list:** focus goes to the previous row's select, or to the search field, never to `<body>`. Pinned in Task 4 (`focus after revoking the last row`).

---

### Task 1: `Menu` danger tone

**Files:**

- Modify: `apps/web/src/shell/Menu.tsx` (the `MenuEntry` `item` variant and the item's render, around line 169)
- Modify: `apps/web/src/shell/Menu.css`
- Test: `apps/web/src/shell/Menu.test.tsx`

**Interfaces:**

- Produces: `MenuEntry` `{ kind: 'item'; …; tone?: 'danger' | undefined }`. The item renders `data-tone="danger"` when set and no `data-tone` otherwise.

- [ ] **Step 1: Write the failing tests** in `Menu.test.tsx`: `an item with the danger tone is marked` (open a menu with `{ kind: 'item', label: 'Revoke access', tone: 'danger', onSelect }`, then `getByRole('menuitem', { name: 'Revoke access' }).dataset.tone === 'danger'`) and `items without a tone carry none` (`dataset.tone` undefined).
- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @coauthor/web exec vitest run --project unit src/shell/Menu.test.tsx`. Expected: FAIL (TypeScript error on `tone`, or `dataset.tone` undefined).
- [ ] **Step 3: Implement.** Add `tone` to the `item` variant and `data-tone={entry.kind === 'item' ? entry.tone : undefined}` on the `.menu-item`. CSS: `.menu-item[data-tone='danger'] { color: var(--co-danger); }`. Keep the existing hover and focus styles.
- [ ] **Step 4: Run the tests to see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(web): menu items can take a danger tone`

### Task 2: Content manager `observe` and `discard`

**Files:**

- Modify: `apps/web/src/content/content-manager.ts`
- Modify: `apps/web/src/test/fake-content.ts`
- Test: `apps/web/src/content/content-manager.live.test.ts`; `apps/web/src/test/fake-content.test.ts` (create if absent)

**Interfaces:**

- Produces, on `ContentManager`:
  - `observe(documentId: Uuid, userId: Uuid): ConnectionWatch | null` returns `null` unless an entry is open for that document **and** that user. It never opens or connects anything.
  - `type ConnectionWatch = { subscribe(listener: () => void): () => void; getState(): ConnectionState | null }`, exported from `content-manager.ts`. `getState` returns the same value a lease's `getState` would, or `null` once the entry has closed.
  - `discard(documentId: Uuid): void` closes the entry now through `closeEntry`, whatever its leases or edits in flight. It clears any grace timer and does nothing if the document isn't open. It does **not** destroy the shared socket (spec, "On confirm").
- The fake manager implements both: `observe` returns the held entry's `state`, and `discard` closes the entry and records `discard:<id>` in `calls`.

- [ ] **Step 1: Write the failing live tests** (in the existing file, reusing its server and user helpers):
  - `observe never opens a document`: on a fresh manager, `observe(id, owner.id)` is `null`, and the server's `asked` stays empty.
  - `observe follows an open document and ends with it`: after `acquire`, `observe(...)!.getState()` equals `lease.getState()`; a subscriber is called when the connection state changes; after the last `release` (nothing in flight), `getState()` is `null`.
  - `observe is null for another user's entry`: acquired for `owner`, `observe(id, other.id) === null`.
  - `discard closes at once with leases and edits in flight`: acquire, connect, stop the server, and edit the doc so `unsyncedChanges > 0`. Then `discard(id)`: `observe(id, owner.id) === null` right away (no 30 s grace), `lease.getState()` is `{ kind: 'paused' }`, and `release()` afterwards doesn't throw.
  - `discard leaves other documents connected`: two documents acquired and connected; `discard(a)`; `b`'s lease state stays `connected`, and the server sees no new socket open.
- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @coauthor/web exec vitest run --project live src/content/content-manager.live.test.ts` (local Supabase up). Expected: FAIL, `observe`/`discard` not functions.
- [ ] **Step 3: Implement both** in `createContentManager`. `observe`'s `getState` reads `entry.closed ? null : <the lease getState logic>`, so factor the lease's state logic into one function `shownState(entry)` that both use. Its `subscribe` adds to `entry.listeners` and works after close as a no-op unsubscribe.
- [ ] **Step 4: Add both to the fake manager**, plus one unit test in `fake-content.test.ts`: `the fake observes and discards held documents` (`observe` is null before acquire; reflects `setState` after; `discard` empties it and records `discard:<id>`).
- [ ] **Step 5: Run the live and unit tests.** The live command above and `pnpm --filter @coauthor/web exec vitest run --project unit src/test/fake-content.test.ts`. Expected: PASS. Also run `pnpm --filter @coauthor/web typecheck`: every other `ContentManager` implementation must still compile.
- [ ] **Step 6: Commit.** `feat(web): the content manager observes and discards open documents`

### Task 3: `ConfirmDialog`

**Files:**

- Create: `apps/web/src/sharing/ConfirmDialog.tsx`, `apps/web/src/sharing/ConfirmDialog.css`
- Test: `apps/web/src/sharing/ConfirmDialog.test.tsx`

**Interfaces:**

- Produces: `ConfirmDialog(props: { title: string; body: ReactNode; confirmLabel: string; tone: 'primary' | 'danger'; onConfirm: () => void; onCancel: () => void; fallbackFocus?: () => HTMLElement | null })`. It renders when mounted (the parent mounts it to open it) as a native `<dialog role="alertdialog">` opened with `showModal()`, with `aria-labelledby` set to its `<h2>` and `aria-describedby` set to the body wrapper. It captures `document.activeElement` on mount. On unmount, it focuses that element if still connected, else `fallbackFocus?.()`. `data-layout="phone" | "wide"` comes from `useLayout()`.

- [ ] **Step 1: Write the failing tests:**
  - `opens with focus on Cancel` (`document.activeElement` is the `Cancel` button).
  - `names itself by its title and body` (`getByRole('alertdialog', { name: title })`, and its `aria-describedby` element's text equals the body).
  - `Cancel and Escape call onCancel; the confirm button calls onConfirm`.
  - `a backdrop click does nothing` (a click whose target is the `<dialog>` itself calls neither callback).
  - `Escape closes only the confirmation`: rendered inside a parent `<dialog onCancel={parentCancel}>`, firing `cancel` on the confirmation calls `onCancel` and not `parentCancel`, and a click on the confirmation doesn't reach a parent `onClick` whose handler checks `event.target === event.currentTarget`.
  - `focus returns to the opener, or to the fallback when the opener is gone`.
  - `the danger tone marks the confirm button` (`data-tone="danger"`).
- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @coauthor/web exec vitest run --project unit src/sharing/ConfirmDialog.test.tsx`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `onCancel` on the `<dialog>` calls `event.preventDefault()`, `event.stopPropagation()` and then the prop. `onClick` calls `stopPropagation()` so the share dialog's backdrop handler never sees it. Buttons, in order: `Cancel` (`btn btn-ghost`), then confirm (`btn btn-primary`, or for danger `btn confirm-dialog-danger` with `data-tone="danger"`). CSS: `.confirm-dialog-danger` takes its background from `var(--co-danger)` and its text from the theme's on-danger or contrasting foreground token (find it in `theme/theme.css`; if none exists, use ply's text-on-primary variable and say so in the PR). Phone: a bottom sheet like `.menu-popover[data-variant='sheet']`, buttons stacked full width.
- [ ] **Step 4: Run the tests to see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(web): a confirmation dialog`

### Task 4: Owner row controls: change role and revoke

**Files:**

- Create: `apps/web/src/sharing/CollaboratorControls.tsx`, `apps/web/src/sharing/use-announcement.ts`, `apps/web/src/sharing/role-words.ts`
- Modify: `apps/web/src/sharing/CollaboratorList.tsx`, `apps/web/src/sharing/OpenShareDialog.tsx`, `apps/web/src/sharing/ShareDialog.css`
- Test: `apps/web/src/sharing/ManageCollaborators.test.tsx`

**Interfaces:**

- Consumes: `MenuEntry.tone` (Task 1); `shareDocument`, `revokeAccess` from `@coauthor/sync`; `SharedRole` from `./AddPeople`.
- Produces:
  - `useAnnouncement(): { spoken: string; announce(text: string): void }`. Empties, then fills after 100 ms, as `AddPeople` does, so a repeat is read again. `OpenShareDialog` renders `<p className="sr-only" role="status">{spoken}</p>` once. Leave `AddPeople`'s own region alone.
  - `ROLE_LABELS: Record<Role, string>` (moved from `CollaboratorList`) and `roleWithArticle(role: SharedRole): string`, which returns `an editor` / `a commenter` / `a viewer`. Both in `role-words.ts`.
  - `CollaboratorList` props become `{ userId; entries; standIns; manage: ManageRows | null }`, with `type ManageRows = { db: LocalDatabase; documentId: Uuid; announce(text: string): void; onTransfer(principalId: Uuid, name: string): void; searchField(): HTMLElement | null }`. With `manage === null`, rows look exactly as today.
  - `CollaboratorControls({ entry, name, manage, onRevoked })` renders the select and the `Menu` for one row, inside a `<span className="share-dialog-person-controls">` (Task 7 lays it out on phones). Each row's `<li>` carries `data-principal-id`.

- [ ] **Step 1: Write the failing tests** (fixtures as in `CollaboratorList.test.tsx`: `grant(...)`, `profile(...)`, `open()`). The signed-in user owns `Notes`, with Ana (editor), Ben (viewer) and a rejected grant for Cy (`syncState: 'conflict'`):
  - `the owner's row and a Not saved row have no controls` (no `combobox` or `More actions for …` in those rows; the role still reads as text).
  - `changing a role writes grant.set and announces it`: choose `Commenter` in `Role for Ana Diaz`. Ana's grant `role === 'commenter'`, the last outbox entry is `op: 'grant.set'` with `payload.role === 'commenter'`, and the status region reads `Ana Diaz is now a commenter`.
  - `a pending grant can still be changed` (Ana's grant `syncState: 'pending'`; the select is enabled and writes).
  - `the row menu offers Make owner then Revoke access, the latter in the danger tone`.
  - `revoking writes grant.revoke, drops the row and announces it`: Ana's grant has `revokedAt !== null`, the outbox has `op: 'grant.revoke'`, Ana's row is gone, and the region reads `Revoked access for Ana Diaz`.
  - `focus after revoking moves to the next row's select` (revoke Ana; focus is `Role for Ben …`).
  - `focus after revoking the last row`: revoke Ben, the last row, and focus moves to Ana's select. Then, with only the owner left, focus moves to the `Add people` search field.
  - `a failed role change keeps the stored role and says so`: delete the document row from Dexie, then change Ana's role. The select's value is `editor` again and the region reads `Couldn't change Ana Diaz's role. Try again.`. Same for revoke: `Couldn't revoke access for Ana Diaz. Try again.`
- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @coauthor/web exec vitest run --project unit src/sharing/ManageCollaborators.test.tsx`. Expected: FAIL (no combobox `Role for Ana Diaz`).
- [ ] **Step 3: Implement.** The select is controlled by `entry.role`, so a failed write shows the stored role again. `Make owner` calls `manage.onTransfer(entry.principalId, name)`; Task 5 shows the confirmation, and here `OpenShareDialog` passes a no-op. Before revoking, find the focus target from the DOM order of `li[data-principal-id]` selects: next, else previous, else `searchField()`. After `revokeAccess` resolves, focus it. `OpenShareDialog` passes `manage` only while `role === 'owner'`. Writes catch, `console.warn`, and announce the failure copy above.
- [ ] **Step 4: Run the new tests and the existing sharing tests.** `pnpm --filter @coauthor/web exec vitest run --project unit src/sharing`. Expected: PASS, including the existing `CollaboratorList.test.tsx` and `ShareDialog.test.tsx`.
- [ ] **Step 5: Commit.** `feat(web): the owner changes roles and revokes access in the share dialog`

### Task 5: Dialog for every role, and transfer

**Files:**

- Modify: `apps/web/src/sharing/OpenShareDialog.tsx`, `apps/web/src/editor/ShareButton.tsx`
- Test: `apps/web/src/sharing/ManageCollaborators.test.tsx`, `apps/web/src/sharing/ShareDialog.test.tsx`, `apps/web/src/editor/ShareButton.test.tsx`

**Interfaces:**

- Consumes: `ConfirmDialog` (Task 3), `ManageRows.onTransfer` (Task 4), `transferOwnership` from `@coauthor/sync`.
- Produces: `OpenShareDialog` owns `const [confirming, setConfirming] = useState<Confirming | null>(null)`, where `type Confirming = { kind: 'transfer'; principalId: Uuid; name: string } | { kind: 'leave' }` (Task 6 adds the leave branch). It renders `AddPeople` only for the owner. `ShareButton` renders for any non-null `role` on a non-trashed document.

- [ ] **Step 1: Update and add the failing tests:**
  - `ShareDialog.test.tsx`: replace 2.4's "closes when the user stops being owner" test with `stays open when the user's role changes` (demote the user's own grant to `editor`; the dialog stays, and `Add people` is gone). Keep the trashed, purged, removed and route-change closing tests as they are.
  - `ManageCollaborators.test.tsx`: `a non-owner sees the list with roles as text and no Add people` (the user's own grant is `viewer`, and another user holds `owner`; no `region` `Add people`, no `combobox`, and `Owner` and `Viewer` show as text).
  - `Make owner asks first; Cancel writes nothing` (the alertdialog `Make Ana Diaz the owner?` shows the exact body copy; after `Cancel` the outbox has no `grant.transferOwnership`, and focus is back on `More actions for Ana Diaz`).
  - `switches to the read-only view after a transfer, focus on the dialog`: confirm, and the outbox ends with `op: 'grant.transferOwnership'`, `payload.toPrincipalId === ana`. Ana's row reads `Owner` and sits first, the user's own row reads `Editor`, `Add people` and every `combobox` are gone, the region reads `Ana Diaz is now the owner`, and `document.activeElement` is the share `<dialog>`.
  - `ShareButton.test.tsx`: `shown for editors, commenters and viewers` and `hidden on a trashed document`. Keep the owner test.
- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @coauthor/web exec vitest run --project unit src/sharing src/editor/ShareButton.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `OpenShareDialog`, drop `role !== 'owner'` from `gone` (keep the null-role case: no live grant means the document has left this user). Render the `ConfirmDialog` for `confirming.kind === 'transfer'`, with `fallbackFocus` set to the share `<dialog>` element (keep a ref to it). On confirm: `setConfirming(null)`, `await transferOwnership(db, documentId, principalId)`, then announce. On failure, announce `Couldn't make {name} the owner. Try again.`. `ShareButton`: `if (role === null || trashed) return null`; update its doc comment.
- [ ] **Step 4: Run the tests to see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(web): everyone opens the share dialog; the owner transfers ownership`

### Task 6: Leave

**Files:**

- Create: `apps/web/src/sharing/leave-risk.ts`, `apps/web/src/sharing/use-open-connection.ts`, `apps/web/src/sharing/leave.ts`, `apps/web/src/sharing/LeaveSection.tsx`
- Modify: `apps/web/src/sharing/OpenShareDialog.tsx`, `apps/web/src/sharing/ShareDialog.css`
- Test: `apps/web/src/sharing/leave-risk.test.ts`, `apps/web/src/sharing/leave.test.ts`, `apps/web/src/sharing/LeaveDocument.test.tsx`

**Interfaces:**

- Consumes: `ContentManager.observe` and `discard` (Task 2), `ConfirmDialog` (Task 3), `Confirming` (Task 5), `leaveDocument` from `@coauthor/sync`.
- Produces:
  - `leaveMayLoseEdits(role: Role, state: ConnectionState | null): boolean` is `false` for `viewer`, `commenter` and `owner`. For `editor`, it is `false` only when `state` is `{ kind: 'connected', synced: true, unsyncedChanges: 0 }` (any `readOnly`), and `true` otherwise, `null` included.
  - `useOpenConnectionState(content: ContentManager, documentId: Uuid, userId: Uuid): ConnectionState | null` uses `useSyncExternalStore` over `content.observe(...)`, memoized on its three arguments. It returns `null` when `observe` returns `null`.
  - `leaveAndGo(options: { db: LocalDatabase; content: ContentManager; documentId: Uuid; goHome: () => Promise<void> }): Promise<void>` runs, in this order: `await goHome()`, `content.discard(documentId)`, `await leaveDocument(db, documentId)`. Navigating first unmounts the editor before its doc is closed. On a `leaveDocument` failure it `console.warn`s and resolves: the document stays listed and the user can leave again.
  - `LeaveSection({ onLeave }: { onLeave(): void })` renders the `Leave document` button. `OpenShareDialog` sets `confirming = { kind: 'leave' }` and renders the leave `ConfirmDialog`.

- [ ] **Step 1: Write the failing tests:**
  - `leave-risk.test.ts`: a table over role × state. Editor plus connected, synced, `unsyncedChanges: 0` → false. Editor plus `unsyncedChanges: 2` → true. Editor plus `synced: false` → true. Editor plus each of `offline`, `connecting`, `waiting`, `paused`, `unavailable`, `refused` → true. Editor plus `null` → true. Editor plus `readOnly: true, synced: true, unsyncedChanges: 3` → true. Viewer and commenter with any state → false.
  - `leave.test.ts`, with the fake manager and a seeded document: `leaves in order`, so `goHome` resolves before `calls` contains `discard:<id>`, and the document row is gone after. `queues grant.leave` (the outbox has `op: 'grant.leave'`, `payload.resourceId === id`). `a failed leave keeps the document` (stub `goHome`, delete the user's binding to make `leaveDocument` throw; the promise resolves, the row stays, and `console.warn` is called).
  - `LeaveDocument.test.tsx`, with `renderApp` at `/documents/<id>`, the user an editor, another user the owner, and the content connection set through `content.setState`:
    - `non-owners see Leave document; the owner doesn't`.
    - `Leave asks first, focus on Cancel` (the alertdialog is named `Leave "Notes"?` and shows the exact body).
    - `no warning when connected and synced, even with outbox entries pending` (rename the document first).
    - `warns an editor when changes may not have reached the server` (the `offline` state; the warning copy is in the body).
    - `warns an editor when the connection can't be seen` (open the dialog from `/`, so nothing is held, and `observe` is null).
    - `no warning for a viewer`.
    - `confirming leaves and lands on All documents`: the router's pathname is `/`, the dialog is gone, `content.calls` contains `discard:<id>`, the document is absent from Dexie, and the outbox ends with `grant.leave`.
    - `Cancel writes nothing and returns focus to Leave document`.
- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @coauthor/web exec vitest run --project unit src/sharing/leave-risk.test.ts src/sharing/leave.test.ts src/sharing/LeaveDocument.test.tsx`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement.** `OpenShareDialog` gets `content` from `useRouteContext({ from: '/_signed-in' })`, and `goHome` is `() => navigate({ to: '/' })`. Render `LeaveSection` only when `role` is `editor`, `commenter` or `viewer`. The warning is a `<p>` in the body, after the main sentence, in `data-tone="danger"` (reuse `.share-dialog-note[data-tone='danger']`). On confirm, `setConfirming(null)` and then `void leaveAndGo(...)`. The leave button is `btn btn-ghost share-dialog-leave`, colored `var(--co-danger)`, at the bottom of the body.
- [ ] **Step 4: Run the tests to see them pass.** Same command, then `pnpm --filter @coauthor/web exec vitest run --project unit src/sharing src/editor`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(web): leaving a document from the share dialog`

### Task 7: Phone layout and the whole check

**Files:**

- Modify: `apps/web/src/sharing/ShareDialog.css`
- Test: `apps/web/src/sharing/ManageCollaborators.test.tsx`

- [ ] **Step 1: Write the failing test** `phone rows put the controls on a second line` with `installMatchMedia` at phone width. The share dialog has `data-layout="phone"`, and each managed row's controls sit in a `.share-dialog-person-controls` wrapper (rendered since Task 4). Layout itself can't be asserted in jsdom; the CSS is checked by hand in Step 4.
- [ ] **Step 2: Implement the CSS.** `.share-dialog[data-layout='phone'] .share-dialog-person` wraps (`flex-wrap: wrap`), and `.share-dialog-person-controls` takes the full width, indented to align with the name. `.share-dialog[data-layout='phone'] .share-dialog-leave` is full width.
- [ ] **Step 3: Run everything.** From the repo root with local Supabase up: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: all pass, with no new lint warnings.
- [ ] **Step 4: Check by hand** in `pnpm --filter @coauthor/web dev`, at 1280, 900 and 375 px, in both themes. As the owner: change a role, revoke, and transfer (the dialog switches). As an editor: leave, with the warning both offline and online. Check Escape on a confirmation, the danger colors, and the bottom sheets.
- [ ] **Step 5: Commit.** `style(web): phone layout for managing collaborators`

When finishing, report per `CLAUDE.md`: what was built, which files changed, which tests were added, and that there is no migration to push.
