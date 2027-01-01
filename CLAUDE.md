# CLAUDE.md

Guidance for AI coding agents working in this repository. Read this file fully before starting any task. When this file conflicts with a task description, stop and ask.

## Project overview

A collaborative, offline-capable document editor delivered as a web app (installable PWA) and an Electron desktop app, backed by a Hocuspocus collaboration server and Supabase.

- **V1 (current scope):** document-centric. Rich-text editor, real-time collaboration, per-document sharing, offline create/rename/organize/edit, desktop app.
- **V2 (out of scope, but do not block it):** projects, user groups, team spaces (e.g. a notes area).

Build V1 only. Do not make choices that would block V2 (see "Scope: V1 vs V2").

## Reference docs

Read the relevant section before working in its area. This file holds the rules; these hold the details.

- **Architecture spec (domain model, database, sync, Yjs storage):** [`docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`](docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md). Referred to below as "the spec".
- **Glossary:** `GLOSSARY.md` at the repo root. Use its terms in code, UI copy, and docs, and none of the words it lists under _Avoid_.
- **Decisions (ADRs):** `docs/adr/`. Read before changing anything an ADR covers; reversing one needs the maintainer's approval.
- **Styling:** `PLY.md` at the repo root.

---

## Workflow rules (non-negotiable)

1. **One component per task.** Build only the single component the task asks for. Do not build adjacent components, scaffolding for future tasks, or "while I'm here" improvements.
2. **Stay in scope.** Do not modify files outside the current task's scope. A task may touch the files its component needs (its own source, tests, types, and a migration if approved). If the task requires changes elsewhere, stop and ask.
3. **One branch per task.** Each task runs on its own branch, created from an up-to-date `main`, in the main checkout:
   ```bash
   git switch -c <type>/<task-slug> main
   ```
   Branch types: `feat/`, `fix/`, `chore/`, `test/`, `docs/`, `spike/`.
   Use a git worktree only when the maintainer asks for one (this overrides any skill that defaults to one). Copy the git-ignored `.env.local` files from `apps/web` and `apps/server` into it, or the app won't start there.
4. **Push and merge one branch at a time.** A session may have several branches locally, but push one and open its pull request only once the previous one has merged. This keeps every pull request targeting `main`, so CI always runs, and lets the remaining branches be rebased so they merge cleanly.
   - After each merge, update `main`, rebase the next branch onto it, and rerun the checks in "Testing and definition of done" before pushing.
   - Always target `main`, never another branch.
   - If CI won't run on a branch's pull request, say so and why **before pushing**, and wait for a go-ahead.
5. **Never commit to `main`.** All work happens on branches and is merged by pull request.
6. **Never touch `production`.** `production` is a separate release branch managed only by the maintainer. Do not commit to it, merge into it, rebase it, or open PRs against it.
7. **Exact tech stack.** Use only the libraries listed in "Tech stack." Never substitute a library, never install a library that has not been approved for the current task, and never upgrade or downgrade a dependency without asking first.

## Ask or notify before acting

| Change                                                            | Required action                                                                                                                                                                  |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adding, removing, substituting, or upgrading any dependency       | **Ask first** and wait for approval                                                                                                                                              |
| Database migration (tables, columns, RLS policies, RPC functions) | **Notify before writing it.** Never run `supabase db push` or apply migrations to a remote project. When the task is done, tell the maintainer the migration needs to be pushed. |
| Tiptap/ProseMirror schema change (nodes, marks, attributes)       | **Notify before making it**, and explain backward compatibility and the schema version (see "Collaboration rules")                                                               |
| Electron security settings (see "Electron rules")                 | **Ask first.** Never weaken them to make something work.                                                                                                                         |
| Anything requiring work outside the task's scope                  | **Stop and ask**                                                                                                                                                                 |

If a task can't be completed without one of these, say so and stop rather than working around it.

---

## Tech stack

Versions are pinned in each `package.json` and `pnpm-lock.yaml`; those files are the source of truth. Do not change them without approval.

| Area                      | Choice                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Language                  | TypeScript (`strict`, `noUncheckedIndexedAccess`)                                                                                    |
| UI                        | React, Vite                                                                                                                          |
| Styling                   | ply (`ply-css`); see "Styling"                                                                                                       |
| Icons and font            | Lucide (`lucide-react`); Inter, bundled with the app (never loaded from a font CDN)                                                  |
| Editor                    | Tiptap (ProseMirror)                                                                                                                 |
| CRDT / collaboration      | Yjs, Hocuspocus (server + `@hocuspocus/provider`)                                                                                    |
| Local content persistence | `y-dexie`, in the Dexie metadata database (behind an interface; `docs/adr/0005-content-persistence-on-y-dexie.md`)                   |
| Local metadata database   | Dexie + `dexie-react-hooks`                                                                                                          |
| Online-only server data   | TanStack Query                                                                                                                       |
| UI state                  | Zustand                                                                                                                              |
| Routing                   | TanStack Router (file-based, Vite plugin)                                                                                            |
| Backend                   | Supabase (Postgres, Auth with Google/GitHub OAuth, Storage); Postgres extensions `citext` and `pg_cron`                              |
| Desktop                   | Electron, built with electron-vite, packaged with electron-builder                                                                   |
| PWA                       | vite-plugin-pwa                                                                                                                      |
| Monorepo                  | pnpm workspaces + Turborepo                                                                                                          |
| Lint / format             | ESLint (flat config) + Prettier, with `@tanstack/eslint-plugin-query`, `@tanstack/eslint-plugin-router`, `eslint-plugin-react-hooks` |
| Testing                   | Vitest, React Testing Library, `fake-indexeddb`, Playwright, local Supabase (Supabase CLI)                                           |

## Repository layout

```
apps/
  web/        React + Vite app; the PWA and the renderer for desktop
  desktop/    Electron main process + preload (thin shell around apps/web)
  server/     Hocuspocus server
packages/
  editor/     Tiptap extensions, the shared document schema, content persistence interface
  sync/       Dexie database, outbox, sync worker (metadata sync)
  shared/     Shared types and entity definitions used by client and server
supabase/
  migrations/ SQL migrations (generated with the Supabase CLI)
```

The Tiptap schema lives only in `packages/editor` and is imported by both `apps/web` and `apps/server`. Never define schema nodes or marks in an app.

## Commands

```bash
corepack enable pnpm               # once per machine; Node 25+ no longer bundles Corepack: run `npm install -g corepack` first (the one allowed npm use). Windows without admin: add --install-directory "$APPDATA/npm" (must be on PATH)
pnpm install                       # install (never use npm or yarn)
pnpm dev                           # run all apps via Turborepo
pnpm --filter <package> dev        # run one app/package
pnpm typecheck                     # tsc across the monorepo
pnpm lint                          # ESLint
pnpm format                        # Prettier (write); pnpm format:check to verify
pnpm test                          # Vitest
pnpm test:e2e                      # Playwright (web + Electron)

pnpm supabase start                # local Supabase stack (Docker must be running)
pnpm supabase db reset             # rebuild local DB from migrations
pnpm supabase migration new <name> # create a migration file (notify first)
```

Never run `supabase db push`, `supabase link` against production, or any command that writes to a remote Supabase project.

---

## Architecture: data ownership

Every piece of data has exactly one owner on the client. Never copy data from one owner into another (e.g. never put Dexie data into a TanStack Query cache or a Zustand store).

| Data                                                                   | Owner                                                      | How components read it             |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------- |
| Document content                                                       | Yjs `Y.Doc` (persisted by `y-dexie`, synced by Hocuspocus) | Tiptap editor bound to the `Y.Doc` |
| Metadata (documents, titles, access grants, sync state)                | Dexie                                                      | `useLiveQuery`                     |
| Online-only data (user search for sharing, invites, share-link lookup) | TanStack Query                                             | `useQuery` / `useMutation`         |
| Ephemeral UI state (panels, modals, selection)                         | Zustand                                                    | store hooks                        |
| Presence / cursors                                                     | Yjs awareness via Hocuspocus                               | provider awareness API             |

The document title lives in the Dexie/Postgres metadata row, not in the `Y.Doc`. The editor's title field writes to metadata.

Supabase Realtime is not used for document content. Hocuspocus is the only channel for content sync.

## Offline and sync rules (metadata)

How push, pull, conflicts, tombstones, and access loss work is defined in the spec, §6. Follow it exactly. These rules always apply:

- **IDs are generated on the client** as UUIDv7. Never rely on the database to generate IDs for synced entities (profiles, keyed by the Auth user ID, are the one exception).
- **The UI never waits on the network** to create, rename, organize, or delete. Writes go to Dexie immediately.
- **All metadata writes go through repository functions in `packages/sync`.** Each write updates the Dexie row and appends an outbox entry in the same Dexie transaction. UI code never calls Supabase directly for metadata writes.
- **Mutations are idempotent and replayable** (`mutationId`), and rejected mutations are never dropped silently.
- **Deletes are soft deletes.** Tombstones must sync to other devices.
- **Pull uses `change_seq`** from the `sync_clock` counter (spec §4.1), never `updated_at` or a plain Postgres sequence.
- **Route loaders read from Dexie**, never block on network requests, so navigation works offline.
- **Local editing never depends on a valid session.** An expired token pauses syncing; it does not block editing.

### Schema changes touch three places

Any change to a synced entity requires all of:

1. A new Postgres migration in `supabase/migrations/` (notify first).
2. Updated shared types in `packages/shared`.
3. A **new** Dexie `db.version(n)` block. Never edit an existing version block.

## Collaboration rules (Yjs, Tiptap, Hocuspocus)

Each document has two Yjs docs (content and comments), and the document lifecycle (trash, restore, purge) decides when local content is kept or cleared. Both are defined in the spec, §2 and §7. These rules always apply:

- **Schema changes must be backward compatible.** Clients run different app versions against the same documents (offline devices, staggered updates), and an outdated client deletes node types and strips attributes it doesn't know (`docs/adr/0004-schema-additions-lock-out-outdated-clients.md`). So:
  - Adding a node type, a mark type, or an attribute increments `CONTENT_SCHEMA_VERSION` in `packages/editor`, in the same change. Outdated clients then become read-only until they update.
  - A new value for an existing attribute needs no increment only if older clients already handle unknown values harmlessly (as with `preset:<name>` colors).
  - Renaming or removing nodes, marks, or attributes requires an explicit migration plan approved by the maintainer.
  - Every editor sets Tiptap's `enableContentCheck` and handles `contentError` by making the editor non-editable, never by discarding content.
- **Never write document content outside the Yjs update path.** No direct database writes of document state; no replacing a document's content wholesale on the client.
- **Content persistence goes through the `packages/editor` interface** (`attachPersistence(db, doc, key, { isFromServer })`, which marks changes from the server so they never count as waiting, `saveContent(db, key, doc)` for content no doc has open yet, such as a new copy, `waitingContent(db)` for the documents with changes the server may not have, `markUploaded(db, key, onServer)` to record what it has, `settleReceived(db, key)` to move that record past received changes without asking, `saveBase(db, key, state, replacement)` and `removeBase(db, key)` for the content from before this device went offline, `replaceContent(db, key, doc)` to put the server's version in place of the content or the comments, `storedContent(db, key)` for what is saved, other tabs' edits included, `contentStamp(db, key)` to tell whether the content was replaced, or edited on this device, since (changes from the server don't count), `clearPersistence(db, docId)`, and `clearAllPersistence(db)` for sign-out; spec §5). `saveContent` joins a surrounding transaction, so `createDocument` saves a copy's content with its row. Content is stored by `y-dexie` in the same Dexie database as metadata (`docs/adr/0005-content-persistence-on-y-dexie.md`). Edits the server refused are the exception: a finished copy of them, which no `Y.Doc` is attached to, is set aside as bytes in the `refusedEdits` table of `packages/sync` (refused edits design, §3). `packages/editor` encodes and decodes it. Do not import `y-dexie` elsewhere.
- **Purge, revocation, and leaving clear local content** for both Yjs docs via `clearPersistence`, **in the same Dexie transaction** that removes the metadata. Trashing does not; see spec §2.
- Creating a document writes the Dexie row first; content initializes lazily. A copy is the exception: its content is saved in the same transaction as its row.
- The PWA calls `navigator.storage.persist()` so local data is less likely to be evicted.

## Auth and permissions

- Authentication is Supabase Auth with Google and GitHub OAuth.
- The client passes the Supabase access token to `HocuspocusProvider` **as a function**, so reconnects use a refreshed token.
- The Hocuspocus server verifies tokens in `onAuthenticate` against Supabase's JWKS (using `jose`), then checks document access itself.
- **RLS does not protect the Hocuspocus server path.** The server connects with privileged credentials, so permission checks in server hooks are mandatory.
- **Permissions come from one generic table**, `access_grants` (spec §4.4). Roles and what each may do are in spec §2.
- **No code computes a role except the SQL function `effective_role`** (spec §4.10). RLS policies, RPCs, and Hocuspocus hooks all call it. Never re-implement role logic in TypeScript.
- Every document has **exactly one owner**, held as its one live owner access grant, never as a column (`docs/adr/0001-single-owner-as-access-grant.md`). Ownership changes only through transfer. Never hard-code "owner" as the only access path, and never assume the owner is a user: in V2 it may be a group or project.
- The Hocuspocus server reads and writes Postgres directly (not via the Supabase JS client), since Yjs state is binary.

## Electron rules (security)

Changing anything in this section requires asking first. Never weaken these settings to make a feature work; ask instead.

- Every `BrowserWindow` uses `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`.
- The renderer talks to main only through a typed preload API exposed with `contextBridge` (e.g. `window.desktop.*`), one named function per capability. Never expose `ipcRenderer` or a generic message-passing function.
- The main process validates every IPC argument and checks the sender frame.
- Block navigation away from the app origin (`will-navigate`) and deny `window.open` by default (`setWindowOpenHandler`).
- Links from document content open with `shell.openExternal`, and only for `https:`, `http:`, and `mailto:`. Never open `file:` or other protocols.
- The renderer has a strict Content Security Policy: no `eval`, scripts only from the app, connections only to the configured Supabase and Hocuspocus hosts.
- Production loads the renderer via a custom `app://` protocol (`protocol.handle`), serving only files inside the app bundle and rejecting path traversal. This keeps browser-history routing identical to the web app; never switch desktop to hash routing.
- Deny permission requests (camera, microphone, geolocation, notifications) by default with `setPermissionRequestHandler`.
- Electron Fuses: `RunAsNode` and Node CLI inspect arguments disabled; ASAR integrity and "only load app from ASAR" enabled.
- OAuth runs in the **system browser** with PKCE and returns via a custom-protocol deep link. Never sign in through an embedded `BrowserWindow` or webview. Validate the deep-link callback before accepting tokens.
- Store the Supabase session with `safeStorage`, never in plain files or `localStorage`.
- If Electron is approaching end of support, flag it; do not upgrade it without approval.

## PWA rules

- vite-plugin-pwa in `generateSW` mode, with `registerType: 'prompt'`. Never auto-reload the app; show an "update available" prompt so users aren't interrupted mid-edit.
- Precache only the app shell and static assets. Never cache Supabase API responses or the Hocuspocus WebSocket.
- The service worker is disabled in the Electron build.

## Styling (ply)

- Use **ply** (`ply-css`) only. No other CSS frameworks, CSS-in-JS libraries, or utility frameworks.
- Before writing markup, consult `PLY.md` (ply's agent reference, kept at the repo root) for classes and rules. Do not invent class names; if a class isn't in `PLY.md`, it doesn't exist.
- **Prefer semantic HTML** (`<button>`, `<nav>`, `<dialog>`, `<table>`, headings, labels). ply styles semantic elements automatically; add classes only when semantic HTML isn't enough.
- Custom CSS uses ply's CSS custom properties, never hard-coded colors, so dark mode and contrast guarantees still hold.
- Do not disable focus outlines, override `prefers-reduced-motion`, or remove `sr-only` labels.
- Dark by default. The Theme setting (Dark, Light, Match system) sets `data-theme` to `coauthor-dark` or `coauthor-light`; see the design system spec (`docs/superpowers/specs/2026-12-07-design-system-design.md`).

## Routing

- TanStack Router with file-based routes in `apps/web/src/routes`.
- Never hand-edit `routeTree.gen.ts`; it is generated.
- Use typed search params for editor state that belongs in the URL (e.g. `?comment=`).

## Code style

- TypeScript `strict` with `noUncheckedIndexedAccess`. No `any` without a comment explaining why; prefer `unknown` and narrowing.
- Prettier formats; ESLint must pass with no new warnings. Do not disable rules inline without a comment explaining why.
- Named exports; one component per file.
- Shared types come from `packages/shared`; do not redeclare entity types in apps.

---

## Testing and definition of done

A task is done only when all of the following pass on its branch:

```bash
pnpm typecheck && pnpm lint && pnpm test
```

`pnpm test` includes the database tests (`packages/db-tests`), which need `pnpm supabase start`, and `pnpm supabase db reset` after any migration change.

and the task includes tests at the right layer:

| Change                                            | Required tests                                                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| UI component                                      | Vitest + React Testing Library                                                                                                   |
| Outbox, pull, or sync logic                       | Vitest with `fake-indexeddb`                                                                                                     |
| Yjs / Tiptap behavior                             | Vitest: apply updates to two `Y.Doc`s in different orders and assert convergence                                                 |
| Hocuspocus hooks (auth, permissions, persistence) | Vitest against an in-process Hocuspocus server                                                                                   |
| Migrations, RLS policies, RPC functions           | Integration tests against local Supabase (`supabase start`)                                                                      |
| User-visible offline or multi-user flows          | Playwright (offline via `context.setOffline`, collaboration via two browser contexts, desktop via Playwright's Electron support) |

When the task changes a flow covered by Playwright, run the browser tests that cover it (`pnpm --filter @coauthor/web exec playwright test <file>`). CI runs all of them on every pull request, and all must pass before it merges.

### Writing tests that don't fail by chance

- Wait for a result, never for a length of time. No fixed pauses (`waitForTimeout`) unless a comment explains why nothing on screen can be waited for.
- Before waiting for something to disappear, wait for it, or what it belongs to, to appear. "Not there" is also true before it arrives.
- After an action the rest of the test depends on, such as closing a dialog, check that it worked.
- Don't check speed by the clock in the normal test run. The exception is a guard the maintainer approved, which compares against a baseline measured in the same run rather than a fixed time.
- Run a new or changed browser test at least 10 times, alongside others, before calling it done.
- A test that fails now and then is a possible bug. Find the cause, or report it as open. Never just rerun it until it passes.
- Browser tests in the same file may run at the same time. None may rely on another, or on what another leaves behind.
- A new browser test file needs a place in a topic, in the `e2e` jobs of `.github/workflows/ci.yml`. CI fails without one. A topic takes in every file whose name contains one of its words.
- Put steps that several browser tests share in `apps/web/e2e/app.ts`.

### Reporting

When finishing, report: what was built, which files changed, which tests were added, and any migration the maintainer needs to push.

## Scope: V1 vs V2

V1 builds only: the editor, real-time collaboration, per-document sharing with users, offline mode, and the desktop app.

Do not build projects, groups, team spaces, or folder trees. But keep these V2-safe:

- Use the generic `access_grants` table; never a document-specific permissions shape.
- Don't assume documents only belong to users: the single owner grant's principal may be a group or project in V2.
- Keep the sync layer behind its `packages/sync` interface.

How V2 fits the V1 schema is described in spec §9.

## Open items

- None. The y-dexie spike ran on 2026-12-05 and `y-dexie` was adopted (ADR 0005); checking Hocuspocus and Tiptap on a bridged doc is part of task 2.3.
