# Editor, live (2.3b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the document screen's content to the Hocuspocus server through an app-wide content manager, with a status line, outdated-app handling, server refusals on screen, and a start script for `apps/server`.

**Architecture:** A plain-TypeScript content manager in `apps/web/src/content/` owns every open content `Y.Doc` (through 2.3a's `openContentSession`), one shared `HocuspocusProviderWebsocket`, and one `HocuspocusProvider` per eligible document. Screens borrow documents through leases and read connection state through `useSyncExternalStore`. `apps/server` gets a Vite SSR build of a new `main.ts`.

**Tech Stack:** TypeScript, React 19, Tiptap 3, Yjs, `@hocuspocus/provider` 4.9.0, Zustand (persist), Vitest (jsdom for UI, Node plus local Supabase for live tests), Vite 8.4.0.

**Spec:** `docs/superpowers/specs/2026-12-08-editor-live-design.md` (approved 2026-12-08). Read it alongside this plan; the plan does not repeat its tables.

## Global Constraints

- Dependencies, pinned exactly, and nothing else: `apps/web` `@hocuspocus/provider` `4.9.0`; `apps/web` dev `@coauthor/server` `workspace:*`; `apps/server` dev `vite` `8.4.0`. No migration, no Dexie version, no change to `packages/editor`, `packages/sync` or `packages/shared`.
- Never call Collaboration's `disableCollaboration()`; never clear, reset or replace content on any server answer.
- `y-dexie` is imported nowhere; content persistence only through `openContentSession`.
- Roles come only from grant rows (`useOwnRole`); the connection's scope is used only to lock, never to unlock.
- Banners: `role="status"`, class `alert document-banner`, words plus an icon. The status line has `role="status"`.
- Copy exactly as the spec writes it: "Saved", "Up to date", "Syncing…" (one ellipsis character), "Offline · changes saved on this device", "Not syncing · changes saved on this device", "Can't reach the server · changes saved on this device", "Update coauthor to keep editing", "Update", "You don't have access to this document", "This document is in Trash", "You can view this document", "You can view and comment on this document".
- Retry delays `[5000, 10000, 20000, 40000, 60000]` ms, then 60000 repeating; release grace period 30000 ms; "Syncing…" shown only after 1000 ms unsynced.
- `localStorage` key `coauthor:outdated`; the stateless message is `{"type":"outdated_schema","serverVersion":N}`; document name `doc:{id}`; socket URL `${VITE_COLLAB_URL}?schemaVersion=${CONTENT_SCHEMA_VERSION}`; provider option `sessionAwareness: true`.
- Tests with timers that touch fake-indexeddb use real timers (2.3a ruling); pass short delays through options instead of faking time.
- Glossary: "Trash", never "delete" for documents. Styling: ply classes and `--co-*` variables only.
- Done: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` passes with local Supabase running, plus `pnpm --filter @coauthor/server build` and one manual start of `dist/main.js`.

## Review Focus

1. **A provider recreated for the same document on the shared socket** (refusal then re-acquire, `unauthorized` then resume, `unavailable` then retry, close then immediate re-acquire) must sync; it must not go quietly dead. Pinned in Task 4.
2. **Sign-out that stops on unsynced changes** must leave the open document editable and connected again, not destroyed. Pinned in Task 6.
3. **A rename after the document reached the server** (`syncState` back to `'pending'`) must not disconnect or block content. Pinned in Task 7.
4. **Typing quickly while connected** must not flicker the status line or announce every keystroke. Pinned in Task 8.
5. **A malformed stateless message** (not JSON, wrong type, non-integer version) must be ignored, not lock the app. Pinned in Task 3.

---

### Task 1: Server start script

**Files:**

- Create: `apps/server/src/main.ts`, `apps/server/src/main.test.ts`, `apps/server/src/local-login.ts`, `apps/server/src/local-login.test.ts`, `apps/server/vite.config.ts`, `apps/server/scripts/dev.mjs`, `apps/server/.env.example`
- Modify: `apps/server/package.json` (scripts `build`, `start`, `dev`; dev dependency `vite` `8.4.0`), `apps/server/src/test/global-setup.ts` (use `enableLocalLogin`), `turbo.json` (`build` task, `outputs: ["dist/**"]`, `dependsOn: ["^build"]`)

**Interfaces:**

- Produces: `startServer(env: Record<string, string | undefined>): Promise<{ port: number; stop(): Promise<void> }>` in `main.ts`; `main.ts` calls it only when run as the entry (`import.meta.url === pathToFileURL(process.argv[1]).href`), wires `SIGINT`/`SIGTERM` to `stop()` then `process.exit(0)`, and logs `collab server listening on port N`.
- Produces: `LOCAL_COLLAB_PASSWORD = 'collab-server-local'` and `enableLocalLogin(adminDatabaseUrl: string): Promise<void>` in `local-login.ts`; it throws `Refusing to change collab_server outside local Supabase` unless the URL's host is `127.0.0.1` or `localhost`.

- [ ] **Step 1: Write failing tests.** `local-login.test.ts`: `enableLocalLogin('postgresql://postgres:x@db.example.com:5432/postgres')` rejects with the message above (no connection attempted). `main.test.ts`: `startServer({ DATABASE_URL: inject('serverDatabaseUrl'), SUPABASE_URL: inject('supabaseUrl'), PORT: '0' })` resolves with `port > 0`; a `WebSocket` to `ws://127.0.0.1:${port}` opens; after `stop()` a new `WebSocket` fails to open.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server test -- main local-login`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `local-login.ts`, move the `alter role` from `global-setup.ts` into it, and `main.ts` (`configFromEnv` → `createCollabServer` → `listen`).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Build config.** `vite.config.ts`: `build: { ssr: 'src/main.ts', outDir: 'dist', target: 'node24', emptyOutDir: true }`, `ssr: { noExternal: [/^@coauthor\//] }`. Scripts: `"build": "vite build"`, `"start": "node --env-file-if-exists=.env.local dist/main.js"`, `"dev": "node scripts/dev.mjs"`. `scripts/dev.mjs` (plain JS): reads `.env.local` with `process.loadEnvFile` if present; turns on the local login by importing `postgres` and running the same host check and statement as `local-login.ts` (a `.mjs` file can't import `.ts`, so these few lines are duplicated, with a comment pointing at `local-login.ts`); then runs Vite's `build({ build: { watch: {} } })` and on each `BUNDLE_END` kills and respawns `node dist/main.js` (inheriting stdio and env). `.env.example`: `DATABASE_URL=postgresql://collab_server:collab-server-local@127.0.0.1:54322/postgres`, `SUPABASE_URL=http://127.0.0.1:54321`, `PORT=1234`; the dev script's admin URL is `SUPABASE_DB_URL` or `postgresql://postgres:postgres@127.0.0.1:54322/postgres`.
- [ ] **Step 6: Verify the build.** Run `pnpm --filter @coauthor/server build`, then `node dist/main.js` with the `.env.example` values (local Supabase up). Expected: `collab server listening on port 1234`; Ctrl+C exits cleanly. `dist/main.js` contains no `@coauthor/` import.
- [ ] **Step 7: Commit** `feat(server): start, dev and build scripts`.

### Task 2: Live test setup for `apps/web`

**Files:**

- Modify: `apps/web/package.json` (dependency `@hocuspocus/provider` `4.9.0`; dev `@coauthor/server` `workspace:*`), `apps/web/vitest.config.ts`, `apps/server/package.json` (`exports` adds `"./testing": "./src/test/local.ts"` and `"./global-setup": "./src/test/global-setup.ts"`), new `apps/web/turbo.json`, `pnpm-lock.yaml`
- Create: `apps/web/src/content/live.live.test.ts` (smoke; removed in Task 4 once real tests exist, or kept as the harness check)

**Interfaces:**

- Produces: Vitest projects in `apps/web`: `unit` (current settings, `exclude: ['**/*.live.test.ts', ...defaults]`) and `live` (`environment: 'node'`, `include: ['src/**/*.live.test.ts']`, `globalSetup: ['@coauthor/server/global-setup']` resolved to a path, `setupFiles: ['fake-indexeddb/auto']`, `fileParallelism: false`, timeouts 30000).
- Produces: from `@coauthor/server/testing`: `createSignedInUser`, `createUser`, `seedDocument`, `seedGrant`, `trashDocument`, `purgeDocument`, `adminSql`, `serverDatabaseUrl`, `supabaseUrl`; from `@coauthor/server`: `createCollabServer`.
- `apps/web/turbo.json`: `test.dependsOn: ["^typecheck", "@coauthor/server#test"]`, `cache: false` (the sync clock is global, as `apps/server/turbo.json` explains).

- [ ] **Step 1: Install.** `pnpm --filter @coauthor/web add @hocuspocus/provider@4.9.0 --save-exact` and `pnpm --filter @coauthor/web add -D @coauthor/server@workspace:*`. Expected: lockfile gains no new package versions besides the workspace link (check `git diff pnpm-lock.yaml`).
- [ ] **Step 2: Smoke test** `live.live.test.ts`: start `createCollabServer({ databaseUrl: serverDatabaseUrl, supabaseUrl, port: 0, debounce: 0, maxDebounce: 0 })`, a signed-in user, `seedDocument(user.id)`; a `HocuspocusProvider` with its own socket to `ws://127.0.0.1:${port}?schemaVersion=1` emits `authenticated` with scope `read-write`.
- [ ] **Step 3: Run** `pnpm --filter @coauthor/web test`. Expected: both projects run; the smoke test PASSES; existing unit tests still pass.
- [ ] **Step 4: Commit** `test(web): live tests against an in-process collab server`.

### Task 3: Outdated store

**Files:**

- Create: `apps/web/src/content/outdated-store.ts`, `apps/web/src/content/outdated-store.test.ts`

**Interfaces:**

- Produces: `type OutdatedState = { serverVersion: number | null }`; `type OutdatedStore = StoreApi<OutdatedState> & { report(serverVersion: number): void; isOutdated(): boolean }`; `createOutdatedStore(options?: { storage?: Storage; schemaVersion?: number; window?: Window }): OutdatedStore` (Zustand `persist` with `createJSONStorage`, name `coauthor:outdated`; listens to the window's `storage` event for that key and rehydrates); `useIsOutdated(store: OutdatedStore): boolean`; `parseOutdatedMessage(payload: string): number | null` (returns the version for `{"type":"outdated_schema","serverVersion":N}` with `N` a positive integer, else `null`, never throws).

- [ ] **Step 1: Failing tests:** `isOutdated()` is false initially; `report(2)` with `schemaVersion: 1` makes it true; `report(1)` with `schemaVersion: 1` keeps it false; `report(1)` after `report(3)` keeps `serverVersion` 3; a new store on the same storage starts outdated; a `StorageEvent` for `coauthor:outdated` written by "another tab" updates `isOutdated()`; `parseOutdatedMessage` returns `null` for `'nope'`, `'{"type":"other"}'`, `'{"type":"outdated_schema","serverVersion":"2"}'`, `…:1.5`, `…:0`, and `2` for the valid message.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- outdated-store`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): remember an outdated app across restarts`.

### Task 4: One document's connection

**Files:**

- Create: `apps/web/src/content/connection-state.ts`, `apps/web/src/content/content-connection.ts`, `apps/web/src/content/content-connection.live.test.ts`

**Interfaces:**

- Produces (`connection-state.ts`): the spec's `ConnectionState` union exactly (`waiting`, `paused`, `connecting`, `offline`, `unavailable`, `connected { readOnly, synced, unsyncedChanges }`, `refused { reason: 'forbidden' | 'not_found' | 'trashed' | 'invalid_name' }`).
- Produces (`content-connection.ts`):

  ```ts
  type ContentConnection = {
    getState(): ConnectionState;
    subscribe(listener: () => void): () => void;
    start(): void;   // creates and attaches a provider unless running or refused; clears a pending retry
    pause(): void;   // destroys the provider, clears retries, state 'paused'
    close(): void;   // destroys the provider, clears retries; no further state changes
  };
  createContentConnection(options: {
    documentId: Uuid; doc: Y.Doc; socket: HocuspocusProviderWebsocket;
    getToken: () => Promise<string | null>;
    onOutdated: (serverVersion: number) => void;
    retryDelays?: readonly number[];
  }): ContentConnection
  ```

  Initial state `waiting`. The provider: `name: 'doc:' + documentId`, `document: doc`, `websocketProvider: socket`, `sessionAwareness: true`, `token: async () => (await getToken()) ?? ''`; then `provider.attach()`. Map events: `authenticated` → `connected` (`readOnly: scope === 'readonly'`, `synced: false`, `unsyncedChanges: provider.unsyncedChanges`), resets the retry index; `synced` → `synced: true`; `unsyncedChanges` → count; socket `status` `disconnected` while running → `offline`, `connecting` → `connecting` (unless refused/paused); `stateless` → `parseOutdatedMessage` → `onOutdated`; `authenticationFailed` → the spec's refusal table (`unauthorized` → `paused` plus the retry schedule; `unavailable`/unknown → `unavailable` plus retry; final reasons → `refused`, provider destroyed). Unknown `invalid_name` logs `console.error`.

- [ ] **Step 1: Failing live tests** (each with a server from Task 2's setup and a fresh socket per test, `retryDelays: [50, 100]`):
  - an owner's connection reaches `connected` read-write and `synced: true`; text inserted in `doc` before `start()` is in a second client's doc after it connects (convergence, both directions with concurrent inserts);
  - a viewer (`seedGrant(..., 'viewer')`) reaches `connected` with `readOnly: true`;
  - a stranger → `refused` `forbidden`; an ID never seeded → `refused` `not_found`; an editor on a `trashDocument`ed document → `refused` `trashed`; after `socket.disconnect(); socket.connect()` the state is still `refused` and no `authenticated` follows;
  - `getToken` returning `'garbage'` → `paused`; switching `getToken` to a valid token, the retry connects;
  - a socket to a server whose `databaseUrl` is wrong → `unavailable`; destroy it, start a working server on the same port, and the retry reaches `connected`;
  - a socket URL with `?schemaVersion=0` → `onOutdated` called with `1`, state `connected` read-only;
  - **recreate paths (Review Focus 1):** on one shared socket, for each of (refused then a new connection after a grant is added; paused then `start()`; unavailable then retry; `close()` then an immediate new connection for the same doc), the new connection's insert reaches a second client.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- content-connection`. Expected: FAIL.
- [ ] **Step 3: Implement.** If a recreate test fails with `sessionAwareness: true`, stop and report (spec: the fallback is reconnecting the socket after a refusal).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): a document's connection to the collab server`.

### Task 5: Content manager

**Files:**

- Create: `apps/web/src/content/content-manager.ts`, `apps/web/src/content/content-manager.live.test.ts`

**Interfaces:**

- Consumes: `openContentSession` (`apps/web/src/editor/content-session.ts`, unchanged), `createContentConnection`, `OutdatedStore`.
- Produces: the spec's `ContentManager` and `ContentLease` types exactly (`acquire`, `pause`, `resume(userId)`, `closeAll`; lease `session`, `setOnServer`, `subscribe`, `getState`, `release`), and

  ```ts
  createContentManager(options: {
    db: LocalDatabase; url: string; getToken: () => Promise<string | null>;
    outdated: OutdatedStore; schemaVersion?: number;
    retryDelays?: readonly number[]; releaseGraceMs?: number; // default 30000
  }): ContentManager
  ```

  The manager starts with no user and paused; `resume(userId)` with no user adopts it. Eligibility: session `loaded` resolved, `setOnServer()` called, not paused. The socket is created lazily with `autoConnect` off and `connect()`ed when the first connection starts after it was disconnected; it is `disconnect()`ed when the last entry closes. `close` order: connection `close()`, then `session.close()`.

- [ ] **Step 1: Failing live tests:**
  - two managers (one user, two databases) both `acquire` the same seeded document, `setOnServer()`, `resume(user)`; concurrent inserts converge;
  - nothing connects before `setOnServer()` (no `connecting` state, server sees no connection) or before `resume`;
  - a second `acquire` returns a lease on the same `doc`;
  - release with unsynced changes: insert, `release()` immediately; the entry stays until synced, then closes; a fresh manager reads the text from the server; release with none closes at once (`session.doc` is destroyed, `doc.isDestroyed`);
  - re-acquire within `releaseGraceMs` returns the same `doc`;
  - `pause()` keeps `doc` alive and the lease's state is `paused`; `resume(sameUser)` reconnects; `resume(otherUser)` destroys the first user's docs and connects nothing for them;
  - `closeAll()` destroys every doc and the socket ends `disconnected`;
  - after `token` refresh (a `getToken` that returns a second valid token), a socket reconnect authenticates with the new one (server sees the connection admitted).
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- content-manager`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the app-wide content manager`.

### Task 6: Wiring into the app

**Files:**

- Create: `apps/web/src/content/collab-url.ts` (+ test), `apps/web/src/test/fake-content.ts`
- Modify: `apps/web/.env.example`, `apps/web/src/main.tsx`, `apps/web/src/router.ts`, `apps/web/src/auth/session.ts` (+ its test), `apps/web/src/test/render-app.tsx`

**Interfaces:**

- Produces: `readCollabUrl(env: Record<string, unknown>): string` (throws `VITE_COLLAB_URL is not set; see apps/web/.env.example`). `RouterContext` gains `content: ContentManager` and `outdated: OutdatedStore`.
- Produces: `signOut(supabase, db, content: Pick<ContentManager, 'pause' | 'resume' | 'closeAll'>, userId: Uuid)`: `content.pause()`; on `UnsyncedChangesError` `content.resume(userId)` and rethrow; after the clear succeeds, `content.closeAll()`. **Builder: read `useSignOut` and pass the manager and user from route context; update its callers.**
- Produces (`fake-content.ts`): `fakeContentManager(db: LocalDatabase): { manager: ContentManager; setState(documentId: Uuid, state: ConnectionState): void; onServerCalls: Uuid[]; calls: string[] }` (`calls` records `acquire:<id>`, `release:<id>`, `pause`, `resume:<userId>`, `closeAll` in order), whose leases wrap a real `openContentSession` and start in `waiting`.
- `main.tsx`: creates `outdated = createOutdatedStore()` and the manager with `getToken` from `supabase.auth.getSession()`; `onSignedIn(userId)` → `content.resume(userId)`; `onSessionEnded` → `content.pause()`; `onAuthStateChange` `TOKEN_REFRESHED` → `content.resume(session.user.id)`.

- [ ] **Step 1: Failing tests:** `readCollabUrl` returns the value and throws the message when missing or empty. `session.test.ts`: `signOut` with unsynced outbox entries calls `pause` then `resume(userId)` and rethrows; a clean sign-out calls `pause` then `closeAll` (in that order). **Review Focus 2:** an `App`-level test signs out with an unsynced change while a document is open and the editor still has its text and is editable.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- collab-url session`. Expected: FAIL.
- [ ] **Step 3: Implement**; `renderApp` passes `fakeContentManager(db).manager` and a fresh outdated store on in-memory storage, and returns them.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/web test` and `pnpm --filter @coauthor/web typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): start the content manager with the app`.

### Task 7: Document screen on the manager: lease, editable rule, banners

**Files:**

- Create: `apps/web/src/editor/use-content-lease.ts` (+ test)
- Delete: `apps/web/src/editor/use-content-session.ts` and its test (behaviour moves to the lease hook's tests)
- Modify: `apps/web/src/editor/DocumentScreen.tsx`, `DocumentBanner.tsx` (+ `.css` if needed), `DocumentScreen.test.tsx`, `DocumentRoute.test.tsx`, `apps/web/src/routes/_signed-in/documents.$documentId.tsx`

**Interfaces:**

- Produces: `useContentLease(content: ContentManager, documentId: Uuid): { content: ContentState; connection: ConnectionState; setOnServer(): void }` (`ContentState` as 2.3a's; `connection` through `useSyncExternalStore`, `waiting` while no lease).
- `DocumentScreen` props become `{ db, content: ContentManager, outdated: OutdatedStore, document, role }`; it calls `setOnServer()` in an effect when `document.changeSeq !== null`.
- `BannerKind` becomes `'outdated' | 'no-access' | 'trashed' | 'viewer' | 'commenter'`; `DocumentBanner` takes `onUpdate?: () => void` and renders a `<button type="button">Update</button>` for `outdated`. `DocumentScreen` passes `() => location.reload()`.
- Banner, content-editable and title-editable rules: exactly the spec's "The document screen" section.

- [ ] **Step 1: Failing tests** (`fakeContentManager`):
  - `setOnServer` is called for a row with `changeSeq: 10` and not for `changeSeq: null`; after the row is renamed (`renameDocument`, `syncState` back to `'pending'`) the lease is unchanged and no new acquire happens (**Review Focus 3**);
  - `refused` `forbidden` and `not_found` show "You don't have access to this document", `trashed` shows "This document is in Trash"; each makes the editor read-only and the title an `<h1>`, with the doc's text unchanged; no role banner alongside;
  - `unavailable` and `paused` keep the editor editable with no banner;
  - `connected` `readOnly: true` for an owner shows "You can view this document" and a read-only editor and title; while outdated it shows only the outdated banner; for the owner of a trashed document no banner;
  - outdated (`outdated.report(CONTENT_SCHEMA_VERSION + 1)`) shows "Update coauthor to keep editing" with an Update button that calls `location.reload` (spy via `vi.stubGlobal('location', …)`), locks the editor, and leaves the title editable;
  - a content error shows the same banner with Update;
  - the lease is released on unmount and a new document ID acquires anew.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- DocumentScreen DocumentRoute use-content-lease`. Expected: FAIL.
- [ ] **Step 3: Implement.** Icons: `Lock` for no-access, `Trash2` for trashed (Lucide).
- [ ] **Step 4: Run** the unit project. Expected: PASS, including every 2.3a test.
- [ ] **Step 5: Commit** `feat(web): the document screen follows the server's answer`.

### Task 8: Status line

**Files:**

- Create: `apps/web/src/editor/DocumentStatus.tsx`, `DocumentStatus.css`, `DocumentStatus.test.tsx`
- Modify: `apps/web/src/editor/DocumentScreen.tsx` (render it in the header after the title)

**Interfaces:**

- Produces: `DocumentStatus({ connection, loaded }: { connection: ConnectionState; loaded: boolean })`, plus `statusFor(connection: ConnectionState, online: boolean): { text: string; tone: 'success' | 'syncing' | 'warning' } | null` (the spec's table; `null` for refusals other than `invalid_name`, and when `loaded` is false). Online from `navigator.onLine` and the window's `online`/`offline` events.
- Markup: a `<div role="status" className="document-status" data-tone=…>` with the icon (`Check`, `RefreshCw`, `CloudOff`, `aria-hidden`) and the text. On phones (the existing phone media query used by `DocumentHeader.css`) the text is visually hidden behind a `<button aria-expanded>` around the icon that toggles a visible label; the accessible text stays in the status element. Spin `RefreshCw` with a CSS animation under `prefers-reduced-motion: no-preference` only.

- [ ] **Step 1: Failing tests:** `statusFor` returns each row of the spec's table (one assertion per row, including `waiting` online → "Syncing…" and offline → "Offline · changes saved on this device", read-only synced with `unsyncedChanges: 3` → "Up to date"); the component shows "Saved", then after the state moves to unsynced it still shows "Saved" at 500 ms and "Syncing…" by 1500 ms, and an unsynced state that clears within 1000 ms never shows "Syncing…" (**Review Focus 4**; real timers with `waitFor`); nothing renders for `refused` `trashed` or while not loaded; the phone button toggles a visible label.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test -- DocumentStatus`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the document's status line`.

### Task 9: Full check and pull request

- [ ] **Step 1:** `pnpm supabase start` (if not running), then `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: all pass.
- [ ] **Step 2:** `pnpm --filter @coauthor/server build` and one start of `node dist/main.js`; then `pnpm dev` with `apps/web/.env.local` holding `VITE_COLLAB_URL=ws://127.0.0.1:1234`, open a document in two browser windows signed in as the same local user, and see text cross and the status line read "Saved". Record what was checked in the PR.
- [ ] **Step 3:** Push `feat/editor-live` and open a PR against `main` with what was built, the files, the tests, and "no migration to push".
