# Editor, live (task 2.3b): design

Status: approved by the maintainer · 2026-12-08

This is task 2.3b of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It connects the document screen built in 2.3a (`docs/superpowers/specs/2026-12-08-editor-offline-design.md`) to the Hocuspocus server built in 1.6 (`docs/superpowers/specs/2026-12-07-server-core-design.md`). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. "The design system" means `docs/superpowers/specs/2026-12-07-design-system-design.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

Until now a document's content lives only on the device that wrote it. 2.3b sends it to the collaboration server and brings other devices' changes in, live, so two people (or one person on two devices) see the same document. The document screen says whether its content is saved, syncing or offline, and what the server decided: read-only, refused, or "this app is too old to edit". The server gets a way to run outside its tests, for local development now, the end-to-end test in 2.5 and Render in 3.1.

## Goals

- **A content manager** for the whole app that owns every open content `Y.Doc`, connects it to the server over one shared WebSocket, and keeps a released document connected until the server has its changes.
- **The connection rules** of spec §7.2: the token passed as a function, connecting only once the document's create has synced, and the server's read-only answer final.
- **The header status line** for the document.
- **Outdated app** (ADR 0004): send `CONTENT_SCHEMA_VERSION`; on the server's `outdated_schema` message, lock every editor, remember it across restarts until the app updates, and offer Update. Never reset local content.
- **Server refusals** on the document screen, with `unavailable` and `unauthorized` retried.
- **A start script for `apps/server`**: build, start and dev.

## Non-goals

- **Playwright.** It stays in 2.5 (maintainer, 2026-12-08). 2.3b is covered by Vitest against an in-process server and local Supabase.
- **Uploading documents that aren't open.** Content edited offline in a document that is then closed uploads the next time it is opened. A background upload is the new follow-up task 5.8 (maintainer, 2026-12-08; see "Follow-up").
- **Presence and cursors** (4.1), **comments** (4.10), **access changes while connected** (4.3), **the trashed view and Restore** (4.8), **access lost** (5.3a), **saving a copy of refused edits** (5.3), **the rail's sync status** (5.2), **the PWA update prompt** (5.5).
- **Hosting** (3.1): the build here is what Render will run, but no deploy configuration.

## Anti-goals

- **Resetting or clearing content** for any server answer. Refusals and outdated lock the editor; clearing stays with pull (purge, revoke, leave) and 5.3.
- **Computing a role in TypeScript.** The server's answer is read-only or read-write; the client never derives one from the other facts.
- **The UI waiting on the network.** The editor opens from local content, as in 2.3a; connecting happens behind it.
- **Writing content outside the Yjs update path.** The provider applies remote updates to the doc; nothing else writes.
- **Uploading one user's content with another user's token.** Sign-out stops every connection before the device is cleared, and the manager resumes only for the user its documents were opened for.

## Constraints

- `CLAUDE.md`: the token is a function; Hocuspocus is the only content channel; content persistence only through `@coauthor/editor/persistence`; `y-dexie` imported nowhere else.
- 2.3a rulings that carry over: never call Collaboration's `disableCollaboration()` (it destroys the `Y.Doc`); banners use `role="status"` and `.document-banner` (except the not-saved banners, which are `role="alert"`; see "Banners"); roles come from grant rows and `effective_role` only.
- The server's contract (1.6): document name `doc:{id}`; the `schemaVersion` request parameter; refusal reasons `unauthorized`, `invalid_name`, `not_found`, `forbidden`, `trashed` and the retryable `unavailable`; the stateless message `{"type":"outdated_schema","serverVersion":N}`. Since 2026-12-09 both sides take these from `packages/shared/src/collab.ts`.

## Dependencies (maintainer approved, 2026-12-08)

Pinned exactly:

- `apps/web`: `@hocuspocus/provider` **4.9.0**, the version `apps/server`'s tests already use.
- `apps/server` (dev): `vite` **8.4.0**, already in the lockfile through `apps/web` and Vitest, so the lockfile gains no new package.
- `apps/web` (dev): `@coauthor/server` (`workspace:*`), so its tests start an in-process server. **(call)**

## Approaches (maintainer picked C, 2026-12-08)

|                | Approach                                                                                                                                                                                                                                             | Trade-off                                                                                                                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A              | **The content session owns its provider**, for as long as the document screen is mounted.                                                                                                                                                            | Smallest. But a document closed right after an edit, or edited offline and closed, uploads only when it is opened again; each session retries and handles tokens on its own; every open doc (and 4.10's comments doc) has its own socket. |
| B              | **A React hook in `DocumentScreen`** creates the provider in an effect.                                                                                                                                                                              | Ruled out by the maintainer: the provider must be destroyed before the doc, which would depend on React's effect clean-up order, and retries would be testable only by rendering.                                                         |
| **C (chosen)** | **An app-wide content manager** outside React, like the sync worker. Screens borrow a document from it; it owns the docs, one shared socket, token refresh, retries and the outdated state, and can keep a released document connected until synced. | More state (who holds each document, when to let go), still plain TypeScript and testable against the in-process server. It is the base the background upload (5.8), the rail's content status (5.2) and 5.4's count need.                |

The deciding question (maintainer, 2026-12-08): a document edited offline should upload in V1 without being opened again. That needs C; 2.3b builds C without the background part, which is 5.8.

The start script (maintainer picked A, 2026-12-08):

|                | Approach                                                                                            | Trade-off                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (chosen)** | **Build with Vite**: one bundled `dist/main.js`, workspace packages inlined, npm packages external. | Plain JavaScript in production (Render, 3.1), no new package in the lockfile. A build step and a small Vite config.                         |
| B              | `tsx`                                                                                               | Simplest scripts, but a package new to the repo, and production would run TypeScript through it or 3.1 would add a build anyway.            |
| C              | Node's type stripping plus a hand-written resolve hook                                              | No dependency, but fragile: stripping rejects some TypeScript (`RefusedError`'s parameter property) and relies on Node APIs still settling. |

## Design

### The content manager (`apps/web/src/content/`)

```ts
type ContentManager = {
  /** Borrows a document's content. The first borrow opens it; later ones share it. */
  acquire(documentId: Uuid, userId: Uuid): ContentLease; // the user it is borrowed for (ruling, Task 6)
  /** Stops every connection and keeps every doc (session dropped, sign-out starting). */
  pause(): void;
  /** Reconnects for this user; for another user, closes everything and adopts the new one. */
  resume(userId: Uuid): void;
  /** Closes everything at once (device cleared, user switched, tests). */
  closeAll(): void;
};

type ContentLease = {
  readonly session: ContentSession; // doc + loaded, as in 2.3a
  /** The server has the document (its row has a `changeSeq`); connecting may start. Sticky. */
  setOnServer(): void;
  /** The connection's state, for useSyncExternalStore. */
  subscribe(listener: () => void): () => void;
  getState(): ConnectionState;
  /** Gives the document back. Idempotent. */
  release(): void;
};

createContentManager(options: {
  db: LocalDatabase;
  url: string;                              // VITE_COLLAB_URL
  getToken: () => Promise<string | null>;   // the current Supabase access token
  outdated: OutdatedStore;                  // see "Outdated app"
  schemaVersion?: number;                   // CONTENT_SCHEMA_VERSION; tests override it
  // timing knobs for tests: retry delays, the release grace period
}): ContentManager;
```

Names are calls. It is created once in `main.tsx` beside the sync worker and put on the router context as `content`. Signing in and out are wired there too (see "Session").

**Entries.** One entry per document ID: the 2.3a `ContentSession`, the provider (if any), the connection state, and how many leases hold it. `acquire` on an ID with an entry reuses it and cancels a pending release.

**When it connects.** A provider is created only when all of these hold: the session has `loaded`, a lease called `setOnServer()`, the manager isn't paused (it has a session for its user; see "Session"), and the document isn't refused. **(call: the route already watches the row live, so it tells the lease; the manager needs no query of its own and `apps/web` no direct `dexie` dependency.)**

**"The create has synced"** means the row has a `changeSeq` (`changeSeq !== null`): the server's copy of the row has reached this device, which pull sets and the sync code already uses to tell "the server never had it" (`push.ts`, `pull.ts`). **(call, after the builder check: spec §7.2 words it as `syncState: 'synced'`, but every later rename sets that back to `'pending'`, and a rejected rename keeps `'conflict'`, so that test would drop or block the connection for reasons unrelated to the create. A rejected create never gets a `changeSeq`, so it never connects.)** Once a lease has called `setOnServer()`, the entry stays eligible; nothing disconnects it for a later metadata write.

**The provider.** One `HocuspocusProviderWebsocket` for the manager, created on first use, with `url` set to `VITE_COLLAB_URL` plus `?schemaVersion=N` (the socket class has no parameters option; the server reads the socket's request URL, as its own tests do). Each document gets a `HocuspocusProvider` with `name: 'doc:' + id`, the entry's `document`, the shared `websocketProvider`, `sessionAwareness: true`, and `token: () => getToken()`, so every authentication (including after a reconnect) uses a fresh token. With a shared socket the manager calls `provider.attach()` itself, and `connect()` on the socket when it had been disconnected (`disconnect()` stops it from reconnecting on its own).

**Why `sessionAwareness: true`** (call, after the builder check): destroying a provider sends a Close for its document name. After a refusal the server has already dropped that document from the socket, so it queues the stray Close as the start of a new, unauthenticated document; a provider later recreated for the same document (resume after `unauthorized`, the `unavailable` retry, re-acquiring) then authenticates and receives that queued Close, which silently closes it while the socket still looks connected. Closing and quickly reopening a connected document has a similar race. Session awareness gives each provider instance its own routing key on the socket (a Hocuspocus 4 feature the 4.9 server supports), so a recreated provider never shares state with a destroyed one. The recreate paths each get a test against the real server; if session awareness doesn't remove the problem, the fallback is to reconnect the socket after a refusal, and the builder stops and reports.

**Connection state.**

```ts
type ConnectionState =
  | { kind: 'waiting' } // loaded, create not yet synced
  | { kind: 'paused' } // no session, or the token was refused
  | { kind: 'connecting' }
  | { kind: 'offline' } // the socket is down; the provider will retry
  | { kind: 'unavailable' } // server said `unavailable`; retrying
  | { kind: 'connected'; readOnly: boolean; synced: boolean; unsyncedChanges: number }
  | { kind: 'refused'; reason: 'forbidden' | 'not_found' | 'trashed' | 'invalid_name' };
```

From the provider's events: `authenticated` gives `connected` with `readOnly` from its scope; `synced` and `unsyncedChanges` update the counts; the socket's `status` gives `offline` when it drops; `authenticationFailed` gives the refusal handling below.

**Refusals** (maintainer, 2026-12-08, the table below):

| Reason                               | State         | Provider                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forbidden`, `not_found`, `trashed`  | `refused`     | Destroyed. Not retried while the entry lives; acquiring the document again after it closes tries again. **(call)**                                                                                                                                                                                               |
| `invalid_name`                       | `refused`     | Destroyed, logged as a bug. Cannot happen for an ID from Dexie.                                                                                                                                                                                                                                                  |
| `unauthorized`                       | `paused`      | Destroyed. Recreated on the next `TOKEN_REFRESHED` or `SIGNED_IN` for the same user, and also on the `unavailable` delays: the server answers `unauthorized` when it can't fetch Supabase's signing keys, so a short outage would otherwise pause editing sync until the next refresh, up to an hour. **(call)** |
| `unavailable`, or any unknown reason | `unavailable` | Destroyed, and recreated after 5 s, then 10, 20, 40, 60, 60… s. A successful authentication resets the delay. **(call: delays)**                                                                                                                                                                                 |

A refused provider is destroyed rather than kept, because on a shared socket the provider re-authenticates every time the socket reconnects, which would repeat a final refusal. **(call)**

**Release.** When the last lease is released:

- if the entry is `connected`, not read-only, and has unsynced changes, it stays open until `unsyncedChanges` reaches 0, the connection drops or is refused, or 30 s pass **(call: grace period)**, then closes;
- otherwise it closes at once.

Closing destroys the provider first (detaching it from the shared socket), then closes the session (detaches persistence, destroys the doc), the order 2.3a planned. React's development double mount releases and re-acquires; that either reuses a lingering entry or opens a fresh one, both harmless.

**When pull removes a document** (purge, revoke, leave): persistence detaches itself (1.2) and the route shows the missing state, which releases the lease. An entry left lingering closes on the refusal the server sends or at the end of the grace period. The doc it holds is no longer persisted, so nothing it receives is saved. **(call)**

**The socket.** It disconnects when the last entry closes and connects again on the next provider. `closeAll`, and a `resume` that closes another user's entries, destroy it instead, and the next connect builds a new one: its queue can hold what closed documents sent while offline, which must not go out on a later session's connection (final review). It stays up while paused. **(call)**

**Session** (call, after the builder check). In this app `SIGNED_OUT` also fires when Supabase drops the session (a refused refresh), and local editing must go on then. So the manager has two operations, and its entries belong to one user:

- **`pause()`** destroys every provider and keeps every doc and lease. Entries show `paused`. Called on `SIGNED_OUT`, and by `signOut` before it tries to clear the device. If `signOut` stops with `UnsyncedChangesError`, the session is still there and `resume()` follows, so the open screen carries on.
- **`resume(userId)`** recreates providers for eligible entries, but only entries acquired for `userId`; it closes every entry acquired for anyone else, including entries acquired before the manager had a user (ruling, Task 6). Called on `SIGNED_IN` and on `TOKEN_REFRESHED` for the device's bound user only (`content-auth.ts`, which also hands out a token only for that user). So user A's docs are never authenticated with user B's token.
- **Starting:** until the app knows the session (before the first `resume` or `pause`), entries read `waiting`, so the status line says "Syncing…" or "Offline", not "Not syncing" (final review).
- **`closeAll()`** closes every entry, leased or not. Called after `signOut` has cleared the device, and on a user switch; in both cases the signed-in guard has already left the document screen, or is about to. The manager's user is set by `main.tsx` from `onSignedIn(userId)`.

`getToken` reads `supabase.auth.getSession()` and returns `null` without a session; the manager stays `paused` instead of connecting with an empty token.

### Outdated app (ADR 0004)

`OutdatedStore` (`apps/web/src/content/outdated-store.ts`, name: call): a Zustand store persisted to `localStorage` under `coauthor:outdated`, holding the highest `serverVersion` the server has reported. The app is outdated while `CONTENT_SCHEMA_VERSION < serverVersion`. **(call, stated in the conversation: being outdated is a fact about the app on this device, not about the signed-in user, so it isn't in Dexie's per-user `syncMeta`; and comparing versions means an updated app unlocks itself with no clean-up code.)**

- **Set** by the manager when any provider receives the stateless message `{"type":"outdated_schema","serverVersion":N}`. Malformed messages are ignored.
- **Every editor locks.** `DocumentScreen` reads the store; while outdated, the editor is non-editable and the outdated banner shows, whatever the server's scope says. Other tabs follow through the browser's `storage` event (the store re-reads on it). **(call)**
- **Offline and after restarts** the store is read at start, so the lock holds with no connection.
- **The connection stays open**, read-only on the server's side, so the outdated client keeps receiving others' changes.
- **The banner's Update action** is a button, "Update", that reloads the page (`location.reload()`). Without a service worker (5.5) a reload loads the newest deployed app. If the deployed app is still outdated, the banner simply stays. 5.5 replaces the action with its update prompt. **(call)**
- **2.3a's content check** (`contentError`) still locks just that editor while it's mounted and shows the same banner, now with the Update action. It doesn't write the store, since it carries no server version. **(call)**

### The document screen

`DocumentScreen` replaces `useContentSession` with `useContentLease(manager, documentId, userId)` (name: call), which acquires from the manager in an effect, releases on clean-up, and returns the 2.3a content state (`loading`, `loaded` with `doc`, `failed`) plus the connection state. It calls `setOnServer()` once the row has a `changeSeq`.

**Content editable** when all of: the local role is owner or editor (2.3a), the document isn't trashed (2.3a), the app isn't outdated, the connection isn't `refused`, and the connection isn't `connected` read-only. **The server's read-only answer is final:** it locks the editor even when the local grant says editor, and since 2026-12-22 it stands while disconnected, except for an owner (access changes design, "Web"). **(The reverse, the server saying read-write while the local grant says viewer, keeps the editor read-only until pull brings the new grant: the local grant is never upgraded by the connection. (call))**

**Title editable** (call, after the builder check): the title is metadata, so being outdated (a content-schema fact) doesn't lock it. It locks on the 2.3a rule, on a refusal, and on a server read-only answer while the app isn't outdated, since in those cases the server would reject a rename as a conflict.

**Banners**, in this order **(call)**:

| Condition                                                                   | Banner text                                                                                 | Icon            |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------- |
| a save on this device failed, while offline                                 | "Couldn't save changes on this device. Keep the app open and go online to sync them."       | `TriangleAlert` |
| a save on this device failed, otherwise                                     | "Couldn't save changes on this device. Keep the app open until this document says Saved."   | `TriangleAlert` |
| outdated (store, or a content error)                                        | "Update coauthor to keep editing", with an **Update** button                                | `TriangleAlert` |
| refused `forbidden` or `not_found`                                          | "You don't have access to this document"                                                    | `Lock`          |
| refused `trashed`                                                           | "This document is in Trash"                                                                 | `Trash2`        |
| local role viewer, or server read-only with a local role of owner or editor | "You can view this document" **(call: the server's scope doesn't say viewer or commenter)** | `Eye`           |
| local role commenter                                                        | "You can view and comment on this document"                                                 | `Eye`           |

The two not-saved banners were added after 2.3b (PR #37, from the PR #17 review; recorded 2026-12-09). When `y-dexie` fails to save an edit (storage full, database closed), the edit lives only in the `Y.Doc` in memory: it still uploads while the app stays open, and closing the app loses the edit. Since 5.16 ([design](2026-12-30-save-again-design.md)) it is also saved again until the device has it, which ends the banner, and leaving the document no longer closes it before then. They come first, ahead of "outdated", and use `role="alert"` rather than `role="status"`: they are unexpected, and changes are at risk. "Offline" means the browser is offline or the connection state is `offline`. Editing is never blocked.

The role banners don't show alongside a refusal banner. The "server read-only" case of the viewer banner shows only when the read-only answer can be about the role: not while the app is outdated (the server makes outdated clients read-only) and not for a trashed document (the server admits its owner read-only, and 2.3a shows the owner no banner there). **(call, after the builder check)** `invalid_name` shows no banner; the editor is read-only and the status line says the server can't be reached. **(call)**

### The status line

A new `DocumentStatus` component in the header, after the title, with `role="status"` and words plus an icon (design system §5). **(call: text and icons from the design system's table; the two "Not syncing" and "Can't reach the server" lines are new and follow its pattern.)**

| Connection state                                                                                                                                          | Text                                                    | Icon (Lucide), color                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------ |
| `connected` read-write, synced, no unsynced changes                                                                                                       | "Saved"                                                 | `Check`, `--co-success`                          |
| `connected` read-only, synced                                                                                                                             | "Up to date"                                            | `Check`, `--co-success`                          |
| `connected` read-write not yet synced or with unsynced changes; `connected` read-only not yet synced; `connecting`; `waiting` while the browser is online | "Syncing…"                                              | `RefreshCw` (spins; static under reduced motion) |
| `offline`; `waiting` while the browser is offline                                                                                                         | "Offline · changes saved on this device"                | `CloudOff`, `--co-warning`                       |
| `paused`                                                                                                                                                  | "Not syncing · changes saved on this device"            | `CloudOff`, `--co-warning`                       |
| `unavailable`; refused `invalid_name`                                                                                                                     | "Can't reach the server · changes saved on this device" | `CloudOff`, `--co-warning`                       |
| refused `forbidden`, `not_found`, `trashed`                                                                                                               | nothing (the banner says it)                            | —                                                |
| content still loading                                                                                                                                     | nothing                                                 | —                                                |

- **Read-only connections ignore the unsynced count** (call, after the builder check). The server answers a read-only client's updates with "not synced", and the provider never counts those down, so the count would stay above zero for good (an outdated client with offline edits, or an editor demoted while offline) and "Syncing…" would never end. "Up to date" means this device has the server's content; the local edits the server refused are 5.3's to detect and offer as a copy, and an outdated client's sync once it updates (ADR 0004).
- **No flicker while typing.** Every keystroke briefly makes the provider unsynced, so "Syncing…" shows only after the unsynced state has lasted 1 s; until then the line keeps "Saved". **(call)** This also keeps screen readers from announcing every keystroke.
- **Browser online/offline** (`navigator.onLine` and its events) is used only to word the `waiting` state; the socket decides everything else. **(call)**
- **After a failed save on this device** (PR #37, recorded 2026-12-09): every line drops " · changes saved on this device", since the not-saved banner says otherwise.
- **Phones** (design system §4.5): the icon alone, as a button named "Sync status" with `aria-expanded`, that shows or hides the words beside it. **(call)** The words stay in the status region, next to the button rather than inside it, and are visually hidden until shown, so screen readers still hear each change. (Updated 2026-12-09 to match what was built: with the words as the button's accessible label, as first written here, a change would not be announced unless the button had focus; with the button inside the region, its name would be read with every change.)
- **Read-only users** see the same line: their copy can be offline or syncing too.

### Server start script (`apps/server`)

- **`src/main.ts`**: reads `configFromEnv(process.env)`, creates the server, listens, logs the port, and on `SIGINT`/`SIGTERM` calls `destroy()` (which stores pending changes) and exits. The work is in an exported `startServer(env)` so tests can call it. **(call)**
- **`vite.config.ts`** builds `src/main.ts` for Node (`build.ssr`), into `dist/main.js`, with `@coauthor/*` packages bundled, and the server's own npm dependencies external. Workspace packages' own dependencies (Tiptap and ProseMirror, through `@coauthor/editor`) are inlined, since pnpm keeps them out of the server's reach (final review). `vite` is a dev dependency; the built file needs only the server's own runtime dependencies.
- **Scripts:** `build` (`vite build`), `start` (`node --env-file-if-exists=.env.local dist/main.js`), and `dev`, a small Node script (`scripts/dev.mjs`, plain JavaScript) that runs Vite's build in watch mode and restarts `node dist/main.js` after each rebuild. **(call: one process, no runner package.)** `pnpm dev` at the root then runs the web app and the server together through Turborepo's existing `dev` task.
- **Local login for `collab_server`:** the `dev` script first runs the same `alter role collab_server login password '<local-only value>'` the test setup runs, against local Supabase only (the URL is the local default, and the script refuses any other host). The statement moves into one shared module both use. **(call)**
- **`apps/server/.env.example`**: `DATABASE_URL` (as `collab_server` with the local password), `SUPABASE_URL`, `PORT=1234`.
- **Turborepo:** a `build` task with `dist/**` as outputs; `dist` is already git-ignored. ESLint and Prettier ignore it. **(call)**

### Web configuration

`VITE_COLLAB_URL` (`ws://127.0.0.1:1234` locally) joins `apps/web/.env.example`. `readCollabUrl(env)` (beside `readSupabaseConfig`) throws naming it when it is missing, like the Supabase settings. **(call)**

### Files

```
apps/web/
  package.json                       # @hocuspocus/provider; dev: @coauthor/server
  .env.example                       # VITE_COLLAB_URL
  src/main.tsx                       # create the manager; auth events
  src/router.ts                      # `content` on the router context
  src/auth/session.ts                # pause before clearing on sign-out; closeAll after
  src/content/content-manager.ts     # createContentManager
  src/content/content-connection.ts  # one document's provider, state and retries
  src/content/outdated-store.ts
  src/content/collab-url.ts          # readCollabUrl
  src/content/*.test.ts
  src/editor/content-session.ts      # unchanged API; used by the manager
  src/editor/use-content-lease.ts    # replaces use-content-session.ts
  src/editor/DocumentScreen.tsx      # editable rule, banners, status line
  src/editor/DocumentBanner.tsx      # new kinds, the Update action
  src/editor/DocumentStatus.tsx (+ .css)
  src/editor/*.test.tsx
apps/server/
  package.json                       # build, start, dev; dev: vite
  vite.config.ts
  .env.example
  scripts/dev.mjs
  src/main.ts (+ test)
  src/local-login.ts                 # the local collab_server login, shared with the test setup
turbo.json                           # build task
eslint.config.js, .prettierignore    # ignore dist
docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md   # 2.3b row, 5.8, 5.4, 5.2
```

No migration, no Dexie version block, no `packages/shared` change, no schema change, no change to `packages/editor` or `packages/sync`.

## Tests

**Content manager, against an in-process server** (`apps/web`, Vitest in the Node environment with `fake-indexeddb`, local Supabase, real tokens; the server from `@coauthor/server` on port 0 with debounce 0):

- Two managers (two devices of one user, or an owner and an editor whose grant is seeded as `postgres`) converge after concurrent edits in both directions (`CLAUDE.md`'s Yjs layer).
- Content written before connecting (offline) uploads once `setOnServer()` is called; nothing connects before that.
- **Recreating a provider for the same document on the shared socket works** after each path: a refusal then re-acquire, `unauthorized` then resume, `unavailable` then retry, and close then immediate re-acquire. Each ends with an edit that reaches the server (the `sessionAwareness` call above).
- `pause()` keeps docs and leases and stops all traffic; `resume()` for the same user reconnects; `resume()` for another user closes everything and connects nothing of the first user's.
- A viewer's connection is `connected` read-only.
- Refusals: `forbidden` (a stranger), `not_found` (an ID the server never saw), `trashed` (an editor on a trashed document) each end `refused` with no further authentication attempts, even after the socket reconnects.
- `unauthorized`: a token the server refuses leaves the entry `paused`; a valid token and a resume connect it.
- `unavailable`: a server whose database URL is wrong refuses with `unavailable`; the manager retries on its delay and connects once a working server listens on the same port.
- Outdated: a manager with `schemaVersion: 0` sets the store's `serverVersion`, and its connection is read-only.
- Release: a released document with unsynced changes stays open until the server has them, and the server then holds them; one with none closes at once; re-acquiring during the grace period reuses the entry; the order is provider, persistence, doc.
- `closeAll` destroys every provider and the socket.
- Token as a function: a reconnect after the token is refreshed authenticates with the new token.

**Outdated store** (jsdom): outdated only while `CONTENT_SCHEMA_VERSION` is lower; persisted across a new store; a `storage` event from another tab updates it; it never lowers the stored version.

**Document screen** (jsdom, React Testing Library, a fake lease with a settable connection state):

- Each row of the status table shows its text and icon; "Syncing…" shows only after the unsynced state has lasted 1 s (real timers, as in 2.3a).
- Each refusal shows its banner and a read-only editor; `unavailable` and `paused` keep it editable.
- The server's read-only answer locks an editor's editor and shows "You can view this document".
- Outdated from the store locks the editor and shows the banner; Update calls `location.reload`; a content error shows the same banner with Update.
- `setOnServer` is called once the row has a `changeSeq`, and a later rename (`syncState` back to `'pending'`) doesn't change the connection.
- The title stays editable while outdated and locks on a refusal or a role-based server read-only answer.
- A read-only connection with unsynced local changes shows "Up to date" once synced, not "Syncing…".
- The editor's content is unchanged after each refusal and after outdated.

**Server:** `startServer` listens on the configured port and `destroy` stops it; the dev script's host check refuses a non-local database URL.

**Full check:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` with local Supabase running, plus `pnpm --filter @coauthor/server build` and starting `dist/main.js` once by hand.

## Follow-up (added to the slice plan)

- **5.8 Background content upload** [feat]: a local marker for "content not yet uploaded" per document (a new Dexie version), set by local updates and cleared when the server has them; the content manager opens marked documents in the background when online (one tab, through a Web Lock) and releases them once synced. 5.4's sign-out count and 5.2's rail status read the marker. 5.4 depends on 5.8, since `clearAllPersistence` today clears content that never uploaded without warning.

## Left to the builder

- Internal structure of the manager and connection, helper names, test fixtures.
- Exactly how provider events map to state, as long as the table above holds.
- CSS details of the status line within the design system.
- Whether `useContentLease` subscribes with `useSyncExternalStore` or another hook, as long as no data is copied into another store.
