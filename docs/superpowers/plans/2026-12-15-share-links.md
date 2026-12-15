# Share Links Implementation Plan (task 4.6)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the owner creates, lists and revokes share links in the share dialog, and anyone who opens one signs in if needed, confirms the account, and gets the document.

**Architecture:** the RPCs already exist in Postgres. In the dialog, one hook (`useShareLinks`) owns the `list_share_links` query and the actions, and a `ShareLinks` section holds the form and the rows. A public `/share` route moves the token from the URL into a per-tab `WaitingLink`, which the sign-in route reads to send people back. The sync worker learns to pass `syncNow()` to the tab that holds the sync lock.

**Tech Stack:** TypeScript, React, TanStack Query, TanStack Router, Dexie, Supabase RPC, `BroadcastChannel`, ply, Lucide, Vitest, React Testing Library, `fake-indexeddb`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-15-share-links-design.md` (approved 2026-12-15). Read it with this plan; it holds the reasons and the layouts.

## Global Constraints

- **Branch:** `feat/share-links` in the worktree `../coauthor-share-links`, from `origin/main` at `0454145`. Never commit to `main` or touch `production`. Run `pnpm install` there first.
- **Files:** `apps/web`, `packages/shared/src`, `packages/db-tests/src`, `packages/sync/src/worker.ts` and its test (approved 2026-12-15), and the docs named here. Anything else in `packages/sync`, or in `packages/editor`, `apps/server` or `supabase/`: stop and ask.
- **Dependencies:** none added or changed. No migration, no content schema change.
- **The token** lives only in component state and the tab's `WaitingLink`. Never in Dexie, the query cache, the Zustand store, `localStorage` or a log message.
- **Styling:** ply per `PLY.md`, plus custom CSS on `--co-*` and ply variables only. Touch targets on phones are at least 44px tall.
- **Words** (`GLOSSARY.md`): share link, role, revoke, owner. Never "permission" or "remove".
- **Copy:** every quoted string in the spec, verbatim, including its error tables.
- **`routeTree.gen.ts`** is never edited by hand. `pnpm --filter @coauthor/web build` regenerates it; commit the result.
- **Test command:** `pnpm --filter @coauthor/web exec vitest run --project unit <file>`
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` and `pnpm test:e2e` from the worktree root, with local Supabase running (`pnpm supabase start`).

## Review Focus

1. **A link pasted from a chat with punctuation stuck to it** (`…#token).`) still opens, and one cut short says it is incomplete, not revoked. Pinned in Task 6.
2. **The page is reloaded while the document is still arriving.** The link is still there to open again. Pinned in Task 7.
3. **Another tab switches accounts while the confirmation is open.** Pressing `Open document` never gives access to an account the page didn't name. Pinned in Task 7.
4. **Creating a link succeeds but its answer is lost.** The list reloads, so the owner sees the link and can revoke it. Pinned in Task 4.
5. **The sync tab is paused after an expired session when another tab asks it to sync.** The request ends the pause, as a direct call does. Pinned in Task 2.

## File Structure

| File (`apps/web/src/` unless given)                         | Responsibility                                                 |
| ----------------------------------------------------------- | -------------------------------------------------------------- |
| `packages/shared/src/rows.ts`                               | `ShareLinkRow`, its keys, `ShareLink`                          |
| `packages/sync/src/worker.ts`                               | `syncNow()` reaches the tab that syncs                         |
| `supabase-errors.ts` (new)                                  | `reasonOf` and `isAuthRefusal`, moved from their current files |
| `sharing/share-links.ts` (new)                              | Owner RPC calls, expiry, URL, failure text; no React           |
| `sharing/link-use.ts` (new)                                 | Who joined through each link, from Dexie                       |
| `sharing/use-share-links.ts` (new)                          | The query and the actions                                      |
| `sharing/short-date.ts`, `sharing/use-copied.ts` (new)      | Taken out of `PendingInviteRow.tsx`, used by both              |
| `sharing/CreateShareLink.tsx` (new)                         | The button, the form and the new link                          |
| `sharing/ShareLinks.tsx`, `sharing/ShareLinkRow.tsx` (new)  | The section; one row                                           |
| `share-link/waiting-link.ts` (new)                          | The tab's waiting link                                         |
| `share-link/open-link.ts` (new)                             | `redeem_share_link` and its failures; no React                 |
| `share-link/use-link-account.ts` (new)                      | Which account will get access                                  |
| `share-link/SharePage.tsx`, `share-link/Arriving.tsx` (new) | The page; the wait for the document                            |
| `routes/share.tsx` (new), `routes/sign-in.tsx`              | Guards                                                         |

---

### Task 1: Shared share link types

**Files:**

- Modify: `packages/shared/src/rows.ts` (after `CreateInviteResult`)
- Test: `packages/db-tests/src/wire-format.test.ts`

**Interfaces:**

- Produces, from `@coauthor/shared`:

```ts
export type ShareLinkRow = {
  id: Uuid;
  resource_type: 'document';
  resource_id: Uuid;
  role: Exclude<Role, 'owner'>;
  created_by: Uuid;
  created_at: Timestamp;
  expires_at: Timestamp | null;
  revoked_at: Timestamp | null;
};
export const SHARE_LINK_ROW_KEYS: readonly (keyof ShareLinkRow)[]; // `as const satisfies`, like the others
export type ShareLink = CamelKeys<ShareLinkRow>;
```

- [ ] **Step 1: Write the failing test** in `wire-format.test.ts`, `share links match their shared type`: the owner creates a link with `createLink(owner, docId, 'viewer')`, then selects `public.list_share_links(docId)`. Assert:

```ts
expect(rows).toHaveLength(1);
expect(sortedKeys(rows[0]?.l)).toEqual([...SHARE_LINK_ROW_KEYS].sort());
```

- [ ] **Step 2: Run it to see it fail.** `pnpm --filter @coauthor/db-tests exec vitest run src/wire-format.test.ts`. Expected: FAIL, `SHARE_LINK_ROW_KEYS` is undefined.
- [ ] **Step 3: Implement** the types, with doc comments in the file's style. Say that `token_hash` is never returned.
- [ ] **Step 4: Run it to see it pass,** then `pnpm typecheck`. Expected: PASS, no errors.
- [ ] **Step 5: Commit.** `feat(shared): types for share links`

### Task 2: `syncNow()` reaches the tab that syncs

**Files:**

- Modify: `packages/sync/src/worker.ts`
- Test: `packages/sync/src/worker.test.ts`

**Interfaces:**

- Produces: no signature change. `syncNow()` in a started worker without the lock posts a request and resolves at once. The channel is named `coauthor-sync:${db.name}`, like the lock.

- [ ] **Step 1: Write the failing tests** in the `lock` group. Start two workers on one `fakeLocks()`, with `intervalMs: NEVER`, and wait for the first one's starting run to finish before counting.
  - `syncNow without the lock makes the holder run`: after `second.syncNow()`, `firstTransport.pulled` grows by one and `secondTransport.pulled` stays `[]`.
  - `a request from another worker ends the holder's pause`: the holder's first pull rejects with `SyncAuthError`; after `second.syncNow()` it pulls again.
  - `a request to a stopped or signed-out holder does nothing`: stop the first (with no second waiting for the lock), and separately sign the device out with `db.syncMeta.delete('userId')`; no pull follows either request.
  - `works without BroadcastChannel`: with it stubbed to `undefined`, `start()` doesn't throw, the holder runs on `syncNow()`, and the other's `syncNow()` resolves.
- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @coauthor/sync exec vitest run src/worker.test.ts`. Expected: the first two FAIL, no second pull.
- [ ] **Step 3: Implement.** Open the channel in `start()` and close it in `stop()`, as part of `Session`. A message does exactly what `syncNow()` does, and only when `holding`. The message is the constant string `'sync-now'`; ignore any other. Update the doc comment on `syncNow`.
- [ ] **Step 4: Run the whole file to see it pass.** Expected: PASS, including `only the lock holder runs`.
- [ ] **Step 5: Commit.** `feat(sync): syncNow asks the tab that holds the lock`

### Task 3: Share link calls and rules

**Files:**

- Create: `apps/web/src/supabase-errors.ts`, `apps/web/src/sharing/share-links.ts`, `apps/web/src/sharing/link-use.ts`, `apps/web/src/sharing/short-date.ts`, `apps/web/src/sharing/use-copied.ts`
- Modify: `apps/web/src/sharing/invites.ts`, `apps/web/src/sync/supabase-transport.ts`, `apps/web/src/sharing/PendingInviteRow.tsx` (import what moved)
- Test: `apps/web/src/sharing/share-links.test.ts`, `apps/web/src/sharing/link-use.test.ts`

**Interfaces:**

- Consumes: Task 1's types; `SharedRole` from `./AddPeople` (type import).
- Produces:

```ts
// supabase-errors.ts (moved, not rewritten)
export function reasonOf(error: unknown): string | null; // from invites.ts
export function isAuthRefusal(error: { code?: string }, status: number): boolean; // from supabase-transport.ts
// sharing/short-date.ts: `Jan 14`, with the year when it isn't `now`'s
export function shortDate(at: Timestamp, now: Date): string;
// sharing/use-copied.ts: true for 2 s after each call
export function useCopied(): [copied: boolean, markCopied: () => void];
// sharing/share-links.ts
export type LinkExpiry = 1 | 7 | 30 | null; // days; null never expires
export const LINK_EXPIRIES: readonly { value: LinkExpiry; label: string }[];
export function shareLinksKey(userId: Uuid, documentId: Uuid); // ['list_share_links', userId, documentId]
export function listShareLinks(supabase: SupabaseClient, documentId: Uuid): Promise<ShareLink[]>;
export function createShareLink(
  supabase: SupabaseClient,
  documentId: Uuid,
  role: SharedRole,
  expiry: LinkExpiry,
  now: Date,
): Promise<string>; // the token
export function revokeShareLink(supabase: SupabaseClient, linkId: Uuid): Promise<void>;
export function isLinkExpired(link: ShareLink, now: Date): boolean; // false when expiresAt is null
export function shareLinkUrl(origin: string, token: string): string;
export function createLinkFailure(error: unknown): string;
// sharing/link-use.ts
export type LinkUse = { joined: ReadonlyMap<Uuid, number>; grantsPending: boolean };
export function readLinkUse(db: LocalDatabase, documentId: Uuid): Promise<LinkUse>;
export function useLinkUse(db: LocalDatabase, documentId: Uuid): LinkUse | undefined;
```

- [ ] **Step 1: Write the failing tests:**
  - `LINK_EXPIRIES` reads `In 1 day`, `In 7 days`, `In 30 days`, `Never`, in that order.
  - `createShareLink` with `now` at `2026-12-15T12:00:00.000Z` and expiry `7` calls `rpc('create_share_link', { p_resource_id, p_role, p_expires_at: '2026-12-22T12:00:00.000Z' })` and resolves to the token; with `null`, the arguments have no `p_expires_at`; it rejects with the RPC's error.
  - `listShareLinks` returns camelCase links; `[]` for `not_found`; rejects for any other error. `revokeShareLink` calls `rpc('revoke_share_link', { p_link_id })`.
  - `isLinkExpired`: true at exactly `expiresAt`, false one second before, false for `null`.
  - `shareLinkUrl('https://coauthor.example', 'abc')` is `https://coauthor.example/share#abc`.
  - `createLinkFailure`: each row of the spec's table.
  - `readLinkUse`, over `fake-indexeddb`: counts only live grants with that `sourceLinkId` whose `syncState` isn't `'conflict'`; leaves out revoked grants, direct grants and other documents; `grantsPending` is true when any grant on the document is `'pending'`, and false for a pending grant on another document.
- [ ] **Step 2: Run them to see them fail.** Expected: FAIL, modules not found.
- [ ] **Step 3: Implement.** `useLinkUse` wraps `readLinkUse` in `useKeyedLiveQuery`, as `useDocumentCollaborators` does. The moves change no behavior.
- [ ] **Step 4: Run them, plus `src/sharing` and `src/sync`, to see them pass.**
- [ ] **Step 5: Commit.** `feat(web): share link calls, expiry and who joined`

### Task 4: `useShareLinks`

**Files:**

- Create: `apps/web/src/sharing/use-share-links.ts`
- Modify: `apps/web/src/test/fake-supabase.ts` (`list_share_links` answers `[]` by default, like `list_invites`)
- Test: `apps/web/src/sharing/use-share-links.test.tsx` (set up as `use-invites.test.tsx` is)

**Interfaces:**

- Consumes: Task 3; `supabase` and `syncNow` from the root route context; `useOnline`, `useHasSession`.
- Produces:

```ts
export type ShareLinksState = {
  /** 'none' while loading, unavailable with nothing loaded, or not the owner. */
  status: 'none' | 'error' | 'ready';
  /** Unrevoked links in server order, expired ones included. */
  links: ShareLink[];
  /** The owner, online, with a session: creating and revoking can work. */
  canChange: boolean;
  retry: () => void;
  /** Resolves to the token. Rejects with the RPC's error. */
  create: (role: SharedRole, expiry: LinkExpiry) => Promise<string>;
  revoke: (link: ShareLink) => Promise<void>;
};
export function useShareLinks(options: {
  userId: Uuid;
  documentId: Uuid;
  owner: boolean;
  documentSynced: boolean | undefined;
}): ShareLinksState;
```

- [ ] **Step 1: Write the failing tests:**
  - `lists links for the owner`; `does not call list_share_links for a non-owner, offline, or without a session`
  - `keeps a loaded list offline, with canChange false`; `an error with nothing loaded is status error, and retry loads again`
  - `creating returns the token, reloads the list and keeps the token out of the cache`: `JSON.stringify` of every query's and mutation's state in the client doesn't contain it
  - `a failed create rejects and reloads the list too`
  - `create and revoke don't wait for the list`: `list_share_links` never settles after the first load; both still resolve
  - `revoking drops the link at once and asks for a sync`; `a failed revoke rejects, keeps it and doesn't sync`
  - `reloads once the document has synced`
- [ ] **Step 2: Run them to see them fail.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement,** following `useInvites`: `retry: false`, cancel then invalidate to reload, the same eslint comment on the key. `create` and `revoke` are plain functions, not `useMutation`, whose cache would keep the token.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit.** `feat(web): a hook for a document's share links`

### Task 5: The Share links section

**Files:**

- Create: `apps/web/src/sharing/ShareLinks.tsx`, `apps/web/src/sharing/ShareLinkRow.tsx`, `apps/web/src/sharing/CreateShareLink.tsx`
- Modify: `apps/web/src/sharing/OpenShareDialog.tsx`, `apps/web/src/sharing/ShareDialog.css`
- Test: `apps/web/src/sharing/CreateShareLink.test.tsx`, `apps/web/src/sharing/ShareLinks.test.tsx`, `apps/web/src/sharing/ManageCollaborators.test.tsx` (the extra revoke line). Drive all three through the open share dialog, as `PendingInvites.test.tsx` does.

**Interfaces:**

- Consumes: Tasks 3 and 4; `Menu`, `ConfirmDialog`, `ROLE_LABELS`, `SHARED_ROLE_OPTIONS`.
- Produces:

```ts
export function ShareLinks(props: {
  db: LocalDatabase;
  documentId: Uuid;
  shareLinks: ShareLinksState;
  announce: (text: string) => void;
}): JSX.Element;
export function CreateShareLink(props: {
  shareLinks: ShareLinksState;
  announce: (text: string) => void;
  /** The `Create link` button, while it shows, for focus after a revoke. */
  buttonRef: Ref<HTMLButtonElement>;
}): JSX.Element;
export function ShareLinkRow(props: {
  link: ShareLink;
  joined: number;
  shareLinks: ShareLinksState;
  /** Whether a role change on this document is still waiting to sync, read when asked. */
  grantsPending: () => Promise<boolean>;
  announce: (text: string) => void;
  /** Called when the link is about to leave the list; the section moves focus once it has. */
  onGone: () => void;
}): JSX.Element;
```

- [ ] **Step 1: Write the failing tests for creating:**
  - `Create link opens the form with Viewer and In 30 days, and focuses the role menu`; `Cancel brings the button back, focused`
  - `creates with the chosen role and expiry`: Editor and `In 1 day`; then `Never` sends no `p_expires_at`
  - `a second press while creating sends nothing more`
  - `shows the link once, with Copy link focused`: the read-only field holds `${window.location.origin}/share#<token>`; announces `Created a viewer link`
  - `Copy link copies the whole URL and says Copied`; `a refused or missing clipboard selects the field and says so`
  - `Done discards the link`: the URL is gone from the dialog and `Create link` has focus; closing and reopening the dialog doesn't show it either
  - `each failure keeps the form's choices`: `not_found`, `invalid`, and any other error
  - `offline disables Create link and Create, and a link just created can still be copied`
- [ ] **Step 2: Write the failing tests for the list:**
  - `rows show role, created, expiry and how many joined`: one expiring, one that never expires, one expired with one person
  - `hides an expired link nobody joined through`
  - `shows the heading and button with no links; nothing for a non-owner`; `goes when the owner transfers the document`
  - `Revoke link asks first and says who loses access`: for three people, for one (`1 person who joined through it`), and for none; `Cancel` calls nothing
  - `confirming revokes, announces, asks for a sync and moves focus`: to the next row's "⋯", else the previous row's, else `Create link`
  - `a pending role change stops the revoke`: shown in the row with no confirmation; and again when the grant becomes pending while the confirmation is open
  - `a failed revoke keeps the row and says so`
  - `a failed load offers Try again, and Create link still works`; `offline keeps the list and disables Revoke link`
  - In `ManageCollaborators.test.tsx`, `revoking a person warns about a share link that still works`: with an unexpired link; not with only an expired one, nor when the list hasn't loaded
- [ ] **Step 3: Run them to see them fail.** Expected: FAIL, modules not found.
- [ ] **Step 4: Implement.** Wire the section after `PendingInvites`, for the owner only. `ShareLinks` calls `useLinkUse`. `ShareLinkRow` renders its own `ConfirmDialog`. Follow `PendingInvites` for moving focus once a row has gone, and `PendingInviteRow` for one action at a time and errors with `role="alert"`. The icon is Lucide `Link`. Both form menus use `placement="below"`, named `Role for the link` and `When the link expires`. Reuse the existing row classes and extend the 44px phone rule to the new buttons.
- [ ] **Step 5: Run all of `src/sharing` to see it pass.** Where an older test's fake server answers every RPC with one shape, make it answer `list_share_links` with `[]`.
- [ ] **Step 6: Look at it.** Run the app against local Supabase. Check the form, the new link and the rows in both themes, at desktop and phone widths.
- [ ] **Step 7: Commit.** `feat(web): share links in the share dialog`

### Task 6: A link that waits through sign-in

**Files:**

- Create: `apps/web/src/share-link/waiting-link.ts`
- Modify: `apps/web/src/router.ts`, `apps/web/src/main.tsx`, `apps/web/src/routes/sign-in.tsx`, `apps/web/src/auth/SignInPage.tsx`, `apps/web/src/auth/use-sign-out.ts`, `apps/web/src/shell/AccountMenu.tsx`, `apps/web/src/test/render-app.tsx`
- Test: `apps/web/src/share-link/waiting-link.test.ts`, `apps/web/src/auth/SignInPage.test.tsx`

**Interfaces:**

- Produces:

```ts
/** The token in a share link's hash, or null when it isn't a whole one. */
export function tokenFrom(hash: string): string | null;
export type WaitingLink = {
  read: () => string | null;
  keep: (token: string) => void;
  /** Forgets the link, and the wish to choose an account. */
  clear: () => void;
  /** The next Google sign-in should ask which account to use. */
  askForAccount: () => void;
  asksForAccount: () => boolean;
};
/** Held in `storage` under `coauthor:share-link`; in memory when it is null or throws. */
export function createWaitingLink(storage: Storage | null): WaitingLink;
/** `window.sessionStorage`, or null where reading it throws. */
export function tabStorage(): Storage | null;
```

`RouterContext.waitingLink: WaitingLink`. `renderApp` supplies one over `memoryStorage()` and returns it. `useSignOut(userId: Uuid)` takes the user instead of reading the signed-in route's context, so the share page can use it.

- [ ] **Step 1: Write the failing tests:**
  - `tokenFrom`: a 43-character base64url token, with or without a leading `#`; the same token followed by `).` or `%20` gives the token; 42 characters, 44 characters and `''` give `null`.
  - `createWaitingLink`: a second instance over the same storage reads what the first kept; `keep` replaces; `clear` forgets the token and the account wish; with `null` and with a storage that throws on every call, it still reads back what it kept.
  - Sign-in page: `says Sign in to open the shared document. while a link waits`, and the usual line without one; `a signed-in user goes to /share with a link waiting`, through `router.state.location.pathname` after `SIGNED_IN` as the existing tests do it, and to `/` without; `Google asks for an account only when wanted`: after `askForAccount()`, Google's options include `queryParams: { prompt: 'select_account' }` and GitHub's don't; `a sign-in that fails keeps the link`.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.** Only the target of the sign-in route's redirect changes, not its conditions. Until Task 7 adds the route, type-check the redirect by adding a minimal `routes/share.tsx` that renders nothing, and regenerate the route tree.
- [ ] **Step 4: Run them, plus all of `src/auth` and `src/shell`, to see them pass,** then `pnpm typecheck`.
- [ ] **Step 5: Commit.** `feat(web): a share link waits through sign-in`

### Task 7: The page a link opens

**Files:**

- Create: `apps/web/src/share-link/open-link.ts`, `apps/web/src/share-link/use-link-account.ts`, `apps/web/src/share-link/SharePage.tsx`, `apps/web/src/share-link/Arriving.tsx`
- Modify: `apps/web/src/routes/share.tsx`
- Test: `apps/web/src/share-link/open-link.test.ts`, `apps/web/src/share-link/SharePage.test.tsx` (with `renderApp`)

**Interfaces:**

- Consumes: Task 6's `WaitingLink`, `tokenFrom`, `useSignOut`; Task 3's `reasonOf`, `isAuthRefusal`; `useDocumentRow`, `useOwnRole`.
- Produces:

```ts
// open-link.ts
export type OpenFailure = 'dead' | 'trashed' | 'signed-out' | 'failed';
export function openShareLink(
  supabase: SupabaseClient,
  token: string,
): Promise<{ documentId: Uuid } | { failure: OpenFailure }>; // never rejects, never logs the token
// use-link-account.ts
export type LinkAccount = { id: Uuid; name: string | null; email: string | null };
/** undefined while unknown. The session's user, or offline without one the local profile's. */
export function useLinkAccount(userId: Uuid): LinkAccount | undefined;
```

**The route.** `beforeLoad`, in order:

1. With a hash: `keep` its token, or `clear` when `tokenFrom` gives `null`; then redirect to `/share` without the hash, with `replace: true`. The token leaves the address bar, and a later `router.invalidate()` can't bring a used one back.
2. With a waiting token and no user on this device (`signedInUserId`): redirect to `/sign-in`.
3. Otherwise return the token and the user ID for the page.

**The page** keeps the last token it was given in state and is keyed by it, so clearing a dead link doesn't turn its message into "This link is incomplete".

- [ ] **Step 1: Write the failing tests for `openShareLink`:** success gives the document ID from `rpc('redeem_share_link', { p_token })`; `not_found` and `purged` give `dead`; `trashed` gives `trashed`; status 401 or a `PGRST301` code gives `signed-out`; any other error, and a rejected call, give `failed`.
- [ ] **Step 2: Write the failing tests for who is visiting,** one per row of the spec's table, in its order, plus:
  - `the token leaves the address bar`: the location has no hash and the link is kept
  - `another link in the same tab replaces the first`: navigate to a second hash; that token is redeemed
  - `offline with an ended session shows the local profile, then recovers`: back online, `getSession` gives a session, `hasSession` becomes true and the button is enabled; when it gives none, the page goes to `/sign-in`
  - `Go to your documents clears the link`
- [ ] **Step 3: Write the failing tests for opening:**
  - `redeems nothing until Open document is pressed, and once for two presses`
  - `names the session's account`: name from `user_metadata.full_name`, then `name`, then `user_name`, as the database does; the email alone when there is none; `Loading…` while the session's user isn't the device's
  - `an account switched in another tab isn't given access`: `getSession` answers with another user when the button is pressed; no `redeem_share_link` call
  - `waits for both the document and the grant, then replaces the page`: put the document, still waiting; put the grant, at `/documents/{id}`; going back doesn't return to `/share`; `syncNow` called once
  - `someone who already has the document goes straight there`
  - `the link is kept until the document opens`: still readable while waiting, gone afterwards
  - `after 10 seconds says it is taking longer, and keeps waiting`
  - `each failure`: its text, and whether `Open document` stays and the link is kept; pressing again after `failed` redeems again
  - `a refused session goes to sign-in and stays there`: with `getSession` still returning a session, the app settles on `/sign-in` with the link kept
  - `Sign out and use another account` signs out, lands on `/sign-in` with the link kept and an account asked for; with unsynced changes it shows the account menu's message and stays
- [ ] **Step 4: Run them to see them fail.**
- [ ] **Step 5: Implement.** On pressing `Open document`, read the session again and compare its user with the account shown before calling the RPC; if they differ, call `router.invalidate()` instead. A refusal sets `hasSession` to `false` and navigates to `/sign-in`, and must skip the "back online" session check, which would set it to `true` again. `Arriving` takes the document ID, holds the 10-second timer, clears the link and navigates with `replace: true`. Reuse `SignInPage.css`'s card classes. `Opening the document…` has `role="status"`, failures `role="alert"`.
- [ ] **Step 6: Run `src/share-link` and `src/auth` to see them pass,** then `pnpm --filter @coauthor/web build` and `pnpm typecheck`. Commit `routeTree.gen.ts` if it changed.
- [ ] **Step 7: Look at it.** Check the confirmation, a dead link and the offline state in both themes, at desktop and phone widths.
- [ ] **Step 8: Commit.** `feat(web): the page a share link opens`

### Task 8: End-to-end test and docs

**Files:**

- Create: `apps/web/e2e/share-links.e2e.ts`
- Modify: `apps/web/playwright.config.ts` (add it to the `chromium` project's `testMatch`)
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`

- [ ] **Step 1: Write the test,** with two browser contexts and the users from `readUsers()`, as `access-changes.e2e.ts` does. `signIn` starts at `/`, so fill the development form on the page the link leads to instead.

`a share link gives access after sign-in, until it is revoked`:

1. Ana creates a document and an editor link, retrying `Create` until the document has synced, as `invites.e2e.ts` does, and reads the URL from the field.
2. Ben, signed out, opens it, sees `Sign in to open the shared document.`, signs in, and sees his email on the confirmation.
3. He presses `Open document`; the editor is editable within 10 seconds.
4. Ana sees him under People with access, and `1 joined` on the link.
5. She revokes the link. Ben's editor stops being editable within 5 seconds.
6. Ben opens the URL again, presses `Open document`, and sees `This link doesn't work.`

`a link opened in a second tab doesn't wait for the interval`: Ben is signed in with one tab open on his documents, opens a second document's link in a new tab of the same context, and its editor shows within 10 seconds. Without Task 2 this takes up to 30.

- [ ] **Step 2: Run it.** `pnpm test:e2e share-links`. Expected: PASS.
- [ ] **Step 3: Update the slice plan.** 4.6's row starts with `Design: docs/superpowers/specs/2026-12-15-share-links-design.md.` 5.1's row: the 30-second first pull is fixed by 4.6, and its two-tab test should also cover a `syncNow()` from the tab without the lock. 6.1's row already covers share links.
- [ ] **Step 4: Run the full definition of done** from Global Constraints. Expected: all pass.
- [ ] **Step 5: Commit.** `test(web): share links end to end` and `docs: slice plan after share links`
