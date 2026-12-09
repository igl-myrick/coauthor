# V1 slice plan

Status: draft for maintainer approval · 2026-12-04 · builder check answered 2026-12-04

This is the build order for the rest of V1: which milestones come in which order, what each one delivers, and the tasks inside each one. It also records the product decisions made while planning it (content schema, import/export, deployment). It builds on `CLAUDE.md` and the architecture spec (`docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`, "the spec") and repeats neither. Terms follow `GLOSSARY.md`.

Each task below becomes its own implementation plan (`docs/superpowers/plans/`) and its own worktree and branch when it starts, per `CLAUDE.md`. This document does not replace those plans; it says what they are and in what order.

Decisions marked **(call)** were made by the plan's author, not the maintainer; flag any you want changed.

---

## 1. Intent

**The V1 user story:** a user signs in, creates a document, and shares it with collaborators. The owner and collaborators then work on it together in real time and produce a rich-text document they can import and export.

**Priority:** collaborative editing works first and foremost. Offline and the desktop app come after, still within V1.

### Goals

- A clickable, end-to-end path (sign in → create → share → edit together) as early as possible, so integration problems surface early.
- Every step built on the real architecture from the start (Dexie, outbox, `packages/sync`, Hocuspocus auth), so nothing is thrown away when offline arrives.
- A deployed instance that real collaborators can use, on free tiers, as soon as the path works.

### Non-goals

- Everything the spec lists as a V1 non-goal.
- Tables in documents.
- `.docx` import/export (a V2 goal; see §3.2).

### Anti-goals (a failure even if it works)

- A temporary shortcut that writes metadata to Supabase directly from UI code "until sync exists". `CLAUDE.md` forbids it, and removing it later costs more than doing it right first.
- A node or mark added to the content schema that has no clean `.docx` equivalent, since V2 must export to `.docx`.
- Building ahead: a task that adds scaffolding for a later milestone.

---

## 2. Approaches considered

|            | Approach                                                                                                                | Trade-off                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **Walking skeleton, then thicken.** Build the thinnest path through every layer, then deepen it milestone by milestone. | Clickable early; integration problems found early. Some packages are built thin first and extended later.                              |
| Rejected   | **Layer by layer.** Finish each package fully (editor, sync, server, web) before the next.                              | Each package built once, but nothing works end to end until late, against the "collaboration first" priority.                          |
| Rejected   | **Spike first, then skeleton.** A throwaway Tiptap + Yjs + Hocuspocus spike before real code.                           | Proves library compatibility for about a day's work, but Foundations tasks 1.1 and 1.6 hit the same problems with little extra rework. |

---

## 3. Product decisions (maintainer, 2026-12-04)

### 3.1 Content schema

The first content schema lives in `packages/editor` (task 1.1). Adding nodes and marks later is fine; renaming or removing them needs an approved migration plan (`CLAUDE.md`), so this list is chosen with care.

- **Text:** paragraph, headings H1–H3, bold, italic, underline, strikethrough, inline code, link, hard break.
- **Blocks:** bulleted list, numbered list, checklist (task list), blockquote, code block, horizontal rule.
- **Text color and highlight:** both offered, each with **eight preset colors plus a color picker**.
  - Presets are stored as **`preset:<name>`** and rendered through CSS custom properties with light and dark values. Custom picks are stored as **`#rrggbb`** and rendered as chosen. Both use the same mark attribute, and the prefix tells them apart, since a bare name like `red` is also a valid CSS color **(call)**.
  - The eight preset names are fixed here, so task 1.1 does not wait for the design system: `red`, `orange`, `yellow`, `green`, `blue`, `purple`, `pink`, `gray`, the same eight for text and highlight **(call)**. Task 1.9 chooses their light and dark values only. Renaming one later needs an approved migration plan.
  - A `preset:` name a client does not know (added by a newer version) renders as no color rather than as a literal CSS value **(call)**.
  - It is the user's job to pick custom colors that read well, as in other document editors. The design system (task 1.9) decides whether the editing page is always paper-white, which would make custom colors read the same for every collaborator whatever their theme.
  - Export maps presets to hex. Pasted or imported colors, in any CSS form (`red`, `rgb(…)`), are normalized to `#rrggbb` and become custom colors **(call)**.
- **Images:** late V1 (milestone 7), after their own spec addendum.
- **Tables:** not in V1.

Creating this schema is the schema notification `CLAUDE.md` requires; approving this document approves it. Later additions follow `docs/adr/0004-schema-additions-lock-out-outdated-clients.md`: an outdated client deletes node types and strips attributes it doesn't know, so every addition bumps `CONTENT_SCHEMA_VERSION` and makes outdated clients read-only.

### 3.2 Import and export

- **V1:** HTML import and export, through Tiptap's `generateHTML` / `generateJSON` (no new dependency), and PDF export through the browser's (or Electron's) print.
- All formats sit behind one import/export module in `packages/editor`, so later formats add a converter there and nothing else changes.
- **Markdown:** optional, late V1, only with a library the maintainer approves.
- **`.docx`:** V2. Library evaluation happens then.
- **Import creates a new document** (a `document.create` whose content is built from the imported file, as the spec's copy flow builds content from JSON, §7.3). It never replaces an existing document's content, which `CLAUDE.md` forbids **(call)**.

### 3.3 Deployment

- **Web app:** Vercel, free Hobby tier. Hobby is for non-commercial use; revisit if coauthor ever charges.
- **Hocuspocus server:** Render, free web service. It sleeps after about 15 idle minutes, and the first connection afterwards waits up to a minute; accepted while testing. Moving to an always-on instance later changes only the host.
- **Backend:** Supabase, free tier (pauses after a week of inactivity; `pg_cron` available). Milestone 3 reuses the existing remote project (ADR 0003).
- **Hosted data is throwaway until V1 ships** (maintainer, 2026-12-04). Until then, migrations may still be squashed or corrected as in ADR 0003, Dexie's `version(1)` may still be edited, the content schema may still change, and the hosted project may be reset whenever a task needs it. Testers are told their documents may be wiped. ADR 0003's rule (never edit or squash migrations that reached a remote project) starts when V1 ships.
- **Sign-up on the hosted instance is open** to any Google or GitHub account **(call)**: no allowlist was asked for. If strangers start using up free-tier limits, an allowlist is a small Auth hook added then.
- Free-tier terms change often. Task 3.1 starts by confirming the current terms of all three.
- **Known risk:** the server needs a Postgres connection that supports `LISTEN`, and Supabase's direct connection is IPv6-only. Task 3.1 confirms Render can reach Supabase, through Supabase's session-mode pooler if needed.

### 3.4 Order

Online first, offline and desktop after, all within V1 (§4).

---

## 4. Milestones

Each milestone ends in something the maintainer can click through. Tasks are one component each (`CLAUDE.md` rule 1); the branch type for each is in brackets. Tasks within a milestone may run in parallel unless "after" says otherwise. Each task's definition of done is `CLAUDE.md`'s, plus the test layer its table requires. A UI task also builds and tests its component's phone layout (design system spec §4.5; phones are a V1 target, maintainer 2026-12-07).

### Milestone 1: Foundations

Nothing user-facing yet beyond sign-in. Every package the skeleton needs exists, at the thickness the skeleton needs.

| #    | Task                                       | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | After     |
| ---- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1.1  | **Content schema** [feat]                  | `packages/editor`: the extensions in §3.1 (colors included), one exported schema used by web and server. Convergence test: two `Y.Doc`s, updates applied in different orders.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |           |
| 1.2  | **Content persistence** [feat]             | `packages/editor`: `attachPersistence`, `clearPersistence`, `clearAllPersistence` over `y-dexie`, in `LocalDatabase` (ADR 0005).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |           |
| 1.3  | **UUIDv7 and the local database** [feat]   | `packages/shared`: a UUIDv7 generator. `packages/sync`: the Dexie schema (spec §5, `version(1)`) and the one snake_case ↔ camelCase conversion (spec §6.3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |           |
| 1.4  | **Repository functions and outbox** [feat] | `packages/sync`: one function per op in spec §6.2, each writing the Dexie row and outbox entry in one transaction; coalescing (§6.1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 1.3       |
| 1.5  | **Sync worker (online)** [feat]            | `packages/sync`: push (§6.3, result handling, conflict marking), pull (§6.4, `removed` handling, profile cleanup), `reset_required` (§6.5), and one worker per origin with Web Locks (§6.1; moved from 5.1, maintainer 2026-12-07). Runs on start, after each push, on window focus, and every 30 seconds while online **(call)**. Supabase Realtime is not used.                                                                                                                                                                                                                                                                                        | 1.4, 1.2  |
| 1.6  | **Hocuspocus server core** [feat]          | `apps/server`: `onAuthenticate` (spec §7.2 steps 1–6), Database extension `fetch`/`store` (live-only write, `touch_content_edited`). Schema version check (ADR 0004): a client whose `CONTENT_SCHEMA_VERSION` is lower than the server's gets a read-only connection, with a reason distinct from a role change.                                                                                                                                                                                                                                                                                                                                         | 1.1       |
| 1.7  | **Web app scaffold** [chore]               | `apps/web`: Vite, React, TanStack Router (file-based), ply-css with `PLY.md` checked against the installed version, Zustand and TanStack Query providers. One placeholder route.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |           |
| 1.8  | **Sign-in (web)** [feat]                   | `apps/web`: Supabase client, Google and GitHub OAuth, session handling, signed-in route guard, `accept_pending_invites()` after sign-in, sign-out (with spec §5's clearing; the unsynced-changes warning comes in 5.4). Also email/password sign-in for **local development and tests only** (maintainer, 2026-12-04): enabled only in local Supabase's config, never on the hosted project, and absent from production builds, with a test proving a production build has no such path. Signing in again when the session ends but the user stays signed in on the device (the sync worker spec's `syncNow()` trigger; added after review, 2026-12-07). | 1.7, 1.10 |
| 1.9  | **Design system** [docs]                   | A spec, not code: screen inventory for every milestone below, layout shells, component inventory, the states every screen must show (loading, empty, offline, syncing, conflict, read-only, access lost), the eight preset colors with light and dark values, and the paper-white page decision. Components are built in the task that first needs them, not here.                                                                                                                                                                                                                                                                                       |           |
| 1.10 | **Theme layer** [feat]                     | `apps/web`: the `coauthor-dark` and `coauthor-light` theme blocks, the script that applies the Theme setting before render, bundled Inter, and Lucide, per the design system spec (`docs/superpowers/specs/2026-12-07-design-system-design.md` §3). Added 2026-12-07 so sign-in (1.8) is styled from the start.                                                                                                                                                                                                                                                                                                                                          | 1.7, 1.9  |

### Milestone 2: Walking skeleton

**Done when:** user A signs in, creates a document, shares it with user B as an editor, and both edit it together in real time in two browsers.

| #    | Task                                    | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | After     |
| ---- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| 2.1  | **App shell** [feat]                    | The signed-in layout from 1.9: navigation, header, account menu with sign-out and the Theme setting (Dark, Light, Match system).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 1.8, 1.9  |
| 2.2  | **Document list and create** [feat]     | The All view (`useLiveQuery`), a create button that writes through 1.4 and navigates to the new document. Sorting by last edited.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 2.1, 1.5  |
| 2.3a | **Editor, offline** [feat]              | Split from 2.3 (maintainer, 2026-12-08); design: `docs/superpowers/specs/2026-12-08-editor-offline-design.md`. The document route: header with the title field (writes `document.update`), banners, and the page. Tiptap bound to the content `Y.Doc` with persistence (1.2) and Yjs undo. Plain formatting keyboard shortcuts; the toolbar comes in 4.2. Viewer and commenter get a read-only editor, decided from the user's grant on the device. Sets `enableContentCheck`; a `contentError` makes the editor non-editable and asks the user to update, never resetting local content.                                                                                                                                                                                                                                                                          | 2.2       |
| 2.3b | **Editor, live** [feat]                 | Split from 2.3 (maintainer, 2026-12-08); design: `docs/superpowers/specs/2026-12-08-editor-live-design.md`. An app-wide content manager (maintainer, 2026-12-08) giving each open document a `HocuspocusProvider` on one shared socket (token passed as a function), keeping a released document connected until synced, connecting only once the create is synced (spec §7.2); the server's read-only answer is final. The header status line. Per ADR 0004: sends `CONTENT_SCHEMA_VERSION` when connecting, and on the outdated-schema reason makes every editor non-editable, persists that until the app updates, and asks the user to update, never resetting local content. Server refusal reasons, with `unavailable` retryable. A start script for `apps/server` (a Vite build, maintainer, 2026-12-08). Playwright stays in 2.5 (maintainer, 2026-12-08). | 2.3a, 1.6 |
| 2.4  | **Share dialog (direct grants)** [feat] | Owner only: search profiles (`search_profiles`), add a collaborator with a role (`grant.set`), list collaborators. Changing roles, revoking, invites and links come in milestone 4.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 2.3b      |
| 2.5  | **Skeleton end-to-end test** [test]     | Playwright, two browser contexts: the "done when" above. Local Supabase and a local server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 2.4       |

### Milestone 3: First deploy

**Done when:** the skeleton runs at a public URL and two real people can complete the milestone 2 path.

| #   | Task                        | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | After |
| --- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 3.1 | **Hosting setup** [chore]   | Confirm free-tier terms (§3.3). Server build and start for Render; web build for Vercel; environment variables for all three; OAuth redirect URLs for Google and GitHub; the `LISTEN` connection check. A guided script for the steps only the maintainer can do (accounts, dashboards, secrets).                                                                                                                                                                            | 2.5   |
| 3.2 | **Hosted Supabase** [chore] | Reuse the existing remote project (§3.3). The maintainer resets it if needed, configures Google and GitHub sign-in, and pushes the migrations (`CLAUDE.md` forbids the agent from doing it); the task writes the checklist and verifies the result. Once OAuth works, the two-window check deferred from 2.3b: one document open in two browser windows signed in as the same user, text crossing between them and the status line reading "Saved" (maintainer, 2026-12-08). | 3.1   |

### Milestone 4: Collaboration complete

**Done when:** every online capability in spec §2 works in the UI. Tasks here are mostly independent of one another.

| #    | Task                                    | Scope                                                                                                                                                                                                                                                                                                                                                                                       |
| ---- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4.1  | **Presence and cursors** [feat]         | Collaborator cursors and names through awareness; who's here now.                                                                                                                                                                                                                                                                                                                           |
| 4.2  | **Formatting toolbar** [feat]           | Every §3.1 format, including both color pickers (presets + custom).                                                                                                                                                                                                                                                                                                                         |
| 4.3  | **Access changes on the server** [feat] | `apps/server`: `LISTEN access_changed`, re-checks, read-only downgrade, disconnect, reconnect on raised access, re-check after `LISTEN` recovers (spec §7.2).                                                                                                                                                                                                                               |
| 4.4  | **Managing collaborators** [feat]       | Share dialog: change role, revoke, transfer ownership; for non-owners, leave (with the spec §2 confirmation).                                                                                                                                                                                                                                                                               |
| 4.5  | **Invites** [feat]                      | Create, list, revoke in the share dialog.                                                                                                                                                                                                                                                                                                                                                   |
| 4.6  | **Share links** [feat]                  | Create (token shown once), list, revoke in the share dialog; the redeem route.                                                                                                                                                                                                                                                                                                              |
| 4.7  | **Lists** [feat]                        | Recent, Starred, Shared with you, Archived; star and archive actions; `userState.touch` on open.                                                                                                                                                                                                                                                                                            |
| 4.8  | **Trash** [feat]                        | Trash, restore, delete forever; the Trash list; read-only Trash view; "Moved to trash by {name}" for anyone who had it open.                                                                                                                                                                                                                                                                |
| 4.9  | **Rejected changes** [feat]             | Showing `syncState: 'conflict'` rows with their reason, dismiss, and Retry / Discard for a rejected create (spec §6.3).                                                                                                                                                                                                                                                                     |
| 4.10 | **Comments** [feat]                     | The comments `Y.Doc` (spec §7.4), thread creation on a selection, replies, edit and delete own comments, resolve, highlights as decorations, "Unknown user". Two-`Y.Doc` convergence test for anchors.                                                                                                                                                                                      |
| 4.11 | **Copies** [feat]                       | `authorize_copy`, ProseMirror JSON → fresh `Y.Doc`, `document.create`; the owner's `allow_copies` toggle (worded as not being protection).                                                                                                                                                                                                                                                  |
| 4.12 | **Import and export** [feat]            | §3.2: HTML in (as a new document) and out, PDF through print. **Look into right-to-left text thoroughly (maintainer, 2026-12-08):** Arabic, Hebrew and mixed-direction content, bidi control characters (U+202A–U+202E, U+2066–U+2069) and `dir` on import and export, and HTML escaping both ways, each with tests. Storing a per-block `dir` attribute is a schema change under ADR 0004. |

### Milestone 5: Offline

**Done when:** the spec §10 Playwright offline cases pass, and the web app installs as a PWA.

| #   | Task                                         | Scope                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.1 | **One sync worker per origin** [test]        | Built in 1.5 (maintainer, 2026-12-07). Left here: a Playwright test of takeover across two tabs.                                                                                                                                                                                                                                                                                                         |
| 5.2 | **Sync status** [feat]                       | Online/offline and pending-changes indicators per the design system. The rail's status includes content not yet uploaded (5.8's marker); the document header's status line came in 2.3b.                                                                                                                                                                                                                 |
| 5.3 | **Losing write access while offline** [feat] | Spec §2: detect refused local edits, offer the copy when `allow_copies` is on, reset to server state.                                                                                                                                                                                                                                                                                                    |
| 5.4 | **Sign-out with unsynced changes** [feat]    | Spec §5's count-and-confirm before clearing. Counts documents whose content hasn't uploaded too, from 5.8's marker, so `clearAllPersistence` never clears unuploaded content unannounced. After 5.8.                                                                                                                                                                                                     |
| 5.5 | **PWA** [feat]                               | vite-plugin-pwa, `generateSW`, `registerType: 'prompt'`, update-available prompt, app shell precache only, `navigator.storage.persist()`. The update prompt is also how an outdated client (ADR 0004) gets editing back.                                                                                                                                                                                 |
| 5.6 | **Offline end-to-end tests** [test]          | The spec §10 Playwright list, except account deletion (7.x).                                                                                                                                                                                                                                                                                                                                             |
| 5.7 | **y-dexie spike** [spike]                    | Done 2026-12-05, ahead of 1.4; `y-dexie` adopted (ADR 0005).                                                                                                                                                                                                                                                                                                                                             |
| 5.8 | **Background content upload** [feat]         | Added 2026-12-08 (maintainer, during 2.3b): a document edited offline uploads without being opened again. A per-document marker for content not yet uploaded (a new Dexie version), set by local updates and cleared once the server has them; the content manager (2.3b) opens marked documents in the background when online, in one tab (Web Lock), and releases them once synced. Feeds 5.2 and 5.4. |

### Milestone 6: Desktop

**Done when:** a packaged desktop app signs in through the system browser, edits offline, and syncs, with every `CLAUDE.md` Electron rule in place.

| #   | Task                                | Scope                                                                                                                                                              |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 6.1 | **Electron shell** [feat]           | `apps/desktop` with electron-vite: window security settings, `app://` protocol, navigation and `window.open` blocking, permission denial, CSP, service worker off. |
| 6.2 | **Preload API** [feat]              | `window.desktop.*`, one function per capability, sender and argument validation; external links through `shell.openExternal`.                                      |
| 6.3 | **Desktop sign-in** [feat]          | System-browser OAuth with PKCE, deep-link callback validation, session in `safeStorage`.                                                                           |
| 6.4 | **Packaging** [chore]               | electron-builder, Fuses, target platforms and signing (§6 open item).                                                                                              |
| 6.5 | **Desktop end-to-end tests** [test] | Playwright's Electron support.                                                                                                                                     |

### Milestone 7: Late V1

| #   | Task                                 | Scope                                                                                                                                                                                                      |
| --- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7.1 | **Account deletion endpoint** [feat] | `apps/server`: `POST /account/delete` (spec §7.2).                                                                                                                                                         |
| 7.2 | **Account deletion flow** [feat]     | Preview, warnings, typed phrase, re-sign-in, `409`/`503` handling; "This account was deleted" on other devices. Playwright case from spec §10, tested as the §6 open item decides.                         |
| 7.3 | **Images spec** [docs]               | A spec addendum: Storage bucket, access tied to `access_grants`, offline uploads, cleanup on purge, `.docx` mapping, and the first `CONTENT_SCHEMA_VERSION` bump (ADR 0004). Its tasks are sliced from it. |
| 7.4 | **Markdown** [feat]                  | Optional, needs library approval (§3.2).                                                                                                                                                                   |

---

## 5. Dependencies to approve

`CLAUDE.md` requires asking before installing anything. These are the packages the tasks above are expected to ask for, so approvals can be batched; each task still asks at its start. All are within the approved stack unless marked.

- **1.1:** Tiptap core, the free Tiptap extensions for §3.1 (StarterKit or its parts, underline, link, task list, text style with color, highlight), Tiptap collaboration, `yjs`.
- **1.2:** `y-dexie` (ADR 0005; `y-indexeddb` replaced).
- **1.3:** `dexie`, `dexie-react-hooks`; `fake-indexeddb` (test). UUIDv7: a small dependency or a hand-written generator, to be decided in 1.3's plan.
- **1.6:** `@hocuspocus/server`, `@hocuspocus/extension-database`, `jose`, a Postgres client (`postgres`, already used by `packages/db-tests`).
- **1.10:** Lucide (`lucide-react`) and Inter, bundled (approved by the maintainer, 2026-12-07).
- **1.7–1.8:** React, Vite, TanStack Router (+ Vite plugin), TanStack Query, Zustand, `ply-css`, `@supabase/supabase-js`, React Testing Library, the three ESLint plugins in `CLAUDE.md`.
- **2.3a:** `@tiptap/react`, `@tiptap/extension-collaboration`, and `yjs` in `apps/web` (approved by the maintainer, 2026-12-08). **2.3b:** `@hocuspocus/provider` in `apps/web`; a TypeScript runner or a build for `apps/server`.
- **2.5:** Playwright.
- **4.1:** Tiptap collaboration cursor extension.
- **5.5:** `vite-plugin-pwa`. **6.x:** Electron, electron-vite, electron-builder, `@electron/fuses`.

---

## 6. Open items

- **Desktop distribution** (6.4): which platforms, and whether installers are code-signed (signing costs money on Windows and macOS; unsigned builds show OS warnings).
- **Testing account deletion end to end** (maintainer to decide before 7.2): the endpoint requires a Google or GitHub sign-in from the last 5 minutes, which test users signed in by email never have. Either a local-only test exception to that check, or the recency check is covered only by the in-process server tests (spec §10) and Playwright covers the flow around it with the endpoint stubbed. Until decided, the default is the second: no exception to a security check.
- **Spec addenda:** §3.1 and §3.2 here extend the spec. They are recorded in this document rather than edited into the spec **(call)**; fold them in if you prefer one reference.

## 7. Left to the builder

- Task boundaries within a milestone may split or merge if a task turns out larger or smaller than one component, as long as each stays one component.
- Visual design, within the design system (1.9).
- Exact pull interval and backoff (§4, 1.5).
