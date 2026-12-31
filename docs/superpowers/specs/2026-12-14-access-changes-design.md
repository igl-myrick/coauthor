# Access changes while connected (task 4.3)

Status: approved by the maintainer · 2026-12-14

Slice plan task 4.3, "Access changes on the server", widened to cover the web app's side too (maintainer, 2026-12-14, option B). Terms follow `GLOSSARY.md`. Decisions marked **(call)** were made by this document's author, not the maintainer; flag any you want changed.

## Intent

The server decides access once, when a connection opens (`onAuthenticate`, spec §7.2). After that, nothing changes it: a revoked collaborator keeps editing, a demoted editor keeps writing, a trashed document stays open for everyone, and a viewer made editor stays read-only until they happen to reconnect. Spec §7.2 says the server must follow access as it changes, through Postgres's `access_changed` notification.

The server alone is not enough. Hocuspocus has no message that tells a client it became read-only, and the web app ignores a document being closed while connected. So a demoted editor would keep typing into edits the server quietly drops, and a revoked one would never see why the document stopped syncing. This task makes the server act on access changes **and** makes the web app show what the server decided, so the change is visible within a second or two on every open device.

## What exists

- **Triggers (no migration).** `_notify_access_changed` (migration `20261205000200`) sends `pg_notify('access_changed', <document id>)` after any insert, update or delete on `access_grants` (by `resource_id`) and after `documents.deleted_at` or `purged_at` changes. `touch_content_edited` does not notify.
- **The check.** `checkAccess(tx, userId, documentName, schemaVersion)` in `apps/server/src/access.ts` returns `{ ok, readOnly, outdatedSchema, … }` or a `FinalRefusalReason`. It is already separate from `onAuthenticate` so it can be re-run (server core design, approach A).
- **Pool room.** Task 3.1 sized `DEFAULT_POOL_MAX` to leave a connection for this task's listener. postgres.js's `sql.listen(channel, onnotify, onlisten)` holds one dedicated connection and calls `onlisten` on every (re)connect.
- **Closing.** Hocuspocus's `connection.close({ reason })` removes one document connection and sends the client a per-document Close carrying the reason; the provider reports it through `onClose` with code 1000 and that reason. The socket stays open for the user's other documents.
- **The web app** (`apps/web/src/content/content-connection.ts`) already has the states this needs: `connected { readOnly }` and `refused { reason }`, with banners and status for each (editor live design, "Refusals"). It handles reasons only from `onAuthenticationFailed`, and the stateless `outdated_schema` message.

## Goals

1. When access to a document changes, every open connection to it (content and comments, on this server instance) is re-checked with the same `checkAccess` used at admission, and:
   - access refused → the connection is closed with the refusal reason (`forbidden`, `trashed`, `not_found`);
   - write access lowered → `connection.readOnly = true`, and the client gets a stateless message `{ "type": "access_changed", "readOnly": true }`;
   - write access raised → the connection is closed with the new reason `reconnect`;
   - unchanged → nothing.
2. Trash closes every connection except the owner's, which becomes read-only (falls out of goal 1 and `checkAccess`). Purge closes every connection; Hocuspocus unloads the document when its last connection leaves, and the storage guard already stops a late store from writing.
3. After the listener's connection drops and comes back, every open connection on the server is re-checked, since notifications sent in between are lost.
4. In the web app, for the content connection:
   - a Close with a final refusal reason → the same handling as a refusal at connect (`refused`, provider destroyed, banner);
   - a Close with `reconnect` → the provider is destroyed and a new one connects at once (fresh sync, fresh scope);
   - the `access_changed` read-only message → the state stays `connected` with `readOnly: true`, so the editor and title lock and the banner shows, exactly as a read-only answer at connect does.
5. The contract lives in `packages/shared/src/collab.ts`: the `reconnect` close reason and the `AccessChangedMessage` type, next to `REFUSAL_REASONS` and `OutdatedSchemaMessage`.

## Non-goals

- Resetting or offering to save local edits the server refused (spec §2, "Losing write access while offline"; task 5.3). Edits typed between the server's change and the client hearing of it are dropped by the server and stay local.
- "Moved to trash by {name}" (task 4.8). A trashed document shows today's "This document is in Trash" banner.
- The comments connection in the web app (task 4.10). The server re-checks comments connections now; 4.10's client follows this contract.
- Closing a deleted account's connections (task 7.1's endpoint does that).
- Cross-instance coordination: each instance listens itself; V1 runs one instance.
- Dropping a connection at token expiry (spec §7.2 keeps it open; unchanged).

## Anti-goals

- **A revoked user keeps receiving the document.** Any path that leaves a refused connection open (a lost notification, a failed re-check, a connection admitted during the change) is a failure even if everything else works.
- **A downgrade looks like a working editor.** The client must lock as soon as the message arrives, not on the next reconnect.
- **Re-implementing role logic.** Re-checks call `checkAccess`, which calls `collab_access` / `effective_role`; no TypeScript decides roles.

## Approaches

| Approach                                                                  | Trade-off                                                                                                                                                                                          |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1 (chosen, maintainer 2026-12-14). Read-only in place, plus a message** | Matches spec §7.2 as written. Presence stays put on a downgrade. One more stateless message type for clients to handle.                                                                            |
| 2. Every write-access change reconnects                                   | One path for raise and lower, no new message. But it departs from spec §7.2, blinks presence on every downgrade, and re-opens the reconnect gap where 4.1b's known presence client ID issue lives. |
| Scope A. Server only, web in a follow-on                                  | Rejected (maintainer, 2026-12-14): until the web task lands, demoted users lose edits silently and revoked users see a document that just stops syncing.                                           |

## Design

### Server (`apps/server`)

**A listener module** **(call: `access-listener.ts`)**, started by `listen()` and stopped by `destroy()`, on a postgres.js client of its own (`max: 1`), like the startup check **(call: postgres.js already gives `listen` a dedicated connection apart from the pool, so this is for lifecycle only: the listener starts and ends with `listen()` and `destroy()`, independent of the hooks' pool)**. It subscribes to `access_changed`; `onlisten` after the first triggers a re-check of every open document. `destroy()` ends it before closing connections.

**A re-check function** **(call: `recheck.ts`)**, testable without Postgres notifications: given a document ID, it finds the open Hocuspocus documents `doc:{id}` and `doc:{id}:comments`, and for each connection runs `checkAccess` with the connection's `userId` and its original `schemaVersion`, then applies goal 1. `ConnectionContext` gains `schemaVersion: string | null` so the re-check sees the same outdated answer as admission.

- **Merging bursts.** Postgres already folds identical notifications within one transaction into one (a transfer's two grant writes arrive once), but separate transactions in quick succession each notify. Re-checks are queued per document: while one runs, further notifications for that document mark it to run once more afterwards; never two at once for a document **(call)**.
- **One query per connection** is fine for V1 sizes; batching by user is left to the builder if it falls out naturally.
- **A check that fails** (database unreachable): the connection is left as it is, the error is logged, and the document is retried after a short delay, up to 3 times **(call)**. If the last attempt fails too, every connection still unchecked on that document is closed with `unavailable` (maintainer, 2026-12-14): the client retries on its delay and is admitted only through a full check, so a revocation made during an outage is never missed. Local editing carries on meanwhile.
- **Admitted during a change.** A connection whose `onAuthenticate` read access before a change committed but joined the document after its re-check ran would be missed. The server keeps one generation counter, moved by every notification and by every re-check of everything after the listener (re)starts (a lost notification is a change too; from the final review, 2026-12-14). `onAuthenticate` records the generation before its check and, if it moved by the time the check returns, runs the check again (the re-run sees the committed change) before admitting. As a fallback for a notification that lands between `onAuthenticate` returning and the connection joining, `connected` re-checks the connection if the generation moved since. Hocuspocus runs `connected` after the client's first sync, so in that narrow fallback window a just-refused client receives the document once; this is accepted **(call)**.
- **Raised access** is detected by comparing the new `readOnly` with `connection.readOnly`. A connection that was read-only only because of an outdated schema stays read-only (its `readOnly` doesn't change), so it is not reconnected.

### Shared (`packages/shared/src/collab.ts`)

- `CLOSE_REASONS` / `CloseReason = FinalRefusalReason | 'unavailable' | 'reconnect'` **(call: names)**.
- `AccessChangedMessage = { type: 'access_changed'; readOnly: true }`. Only `true` is ever sent; raising goes through `reconnect` **(call)**.
- No parser here: the web app parses it in `apps/web/src/content/`, next to `parseOutdatedMessage` (`outdated-store.ts`), so it never trusts the payload's shape **(call)**.

### Web (`apps/web/src/content/content-connection.ts`)

- Handle the provider's `onClose`. It fires both for the server's per-document Close (code 1000, the server's reason) and for the shared socket's own close (the browser's event, which may also be code 1000), so the code doesn't tell them apart: a socket close is recognised by the socket's status and keeps today's `onStatus` handling.
- A server Close with any reason the app doesn't know (Hocuspocus's own "Reset Connection", "Unauthorized" from token sync, "Server closed the connection", `unavailable`) → handled as `unavailable`: provider destroyed, retried on the usual delays (maintainer, 2026-12-14). The document never shows `connected` while nothing syncs, and the delay prevents a tight loop. Since 5.11 (2026-12-28) a server shutting down closes the sockets first, which shows as offline, so "Reset Connection" now means an error ([design](2026-12-28-server-restart-design.md)).
- Final refusal reason → `onRefused(reason)`, unchanged handling.
- `reconnect` → `dropProvider()` then `connect()` immediately, with `retryIndex` untouched. The `sessionAwareness` routing key (editor live design) keeps the new provider clear of the old one.
- `access_changed` → `setConnected({ readOnly: true })`. A later reconnect's scope replaces it.
- **The read-only answer outlives the connection** (added 2026-12-22, milestone 4 review). While disconnected (`offline`, `connecting`, `paused`, `unavailable`) the state carries `wasReadOnly`, and the content, the title and the comments stay locked until the server answers again; a `reconnect` close clears it. Without it, losing the network before the next pull unlocked a demoted editor, whose edits the server then refused. An owner is exempt: their read-only answer is about Trash, and a document restored offline must be editable at once.
- **The new role is pulled at once** (same date): while the server's answer is read-only and the role on this device could still write, the document screen asks for a sync, as it does for Trash. The lock is kept in memory only, so closing the document before that pull lands still falls back to the role on this device (what the server then refuses is task 5.3's).
- After a raise, the editor unlocks only once pull brings the new grant: the connection never upgrades the local role (editor live design, "Content editable"). No change there.

## Tests

- **Server, Vitest against an in-process server and local Supabase** (as `server.test.ts`): revoke closes with `forbidden`; editor → viewer gets read-only and the message, and a later update from it doesn't reach the stored document; viewer → editor closes with `reconnect`; trash closes a non-owner with `trashed` and leaves the owner read-only; restore reconnects the owner; purge closes everyone; notifications from separate transactions in quick succession re-check the document at most twice in a row (one running, one queued); an outdated client's connection isn't reconnected by an unrelated grant change; comments connections follow their own modes (commenter on comments); a failed check leaves the connection open and retries, and closes it with `unavailable` once the retries run out; a connection admitted during a change is re-checked; dropping the listener's backend (`pg_terminate_backend`) and a grant change while it's down are caught by the re-check after it recovers.
- **Web, Vitest:** each Close reason and the message move the state as above (the parser accepts only the exact shape); an unknown server reason retries as `unavailable`; a socket close doesn't refuse. A live test (as `content-manager.live.test.ts`) against the real server: demote (read-only), then raise (`reconnect`, then an edit that reaches the server), then revoke (`refused`). A refused document isn't retried while it stays open (editor live design), so revoke comes last **(call)**.
- **Playwright, two browser contexts** (`CLAUDE.md`, multi-user flows): the owner demotes a collaborator who has the document open → their banner shows read-only and the editor locks; the owner removes them → "You don't have access to this document". Since 5.3a the app then syncs at once, and the [lost-access page](2026-12-30-lost-access-page-design.md) replaces the document.

## Constraints

- No new dependencies, no migration, no schema change, no Electron change.
- `CLAUDE.md` workflow: worktree `../coauthor-access-changes`, branch `feat/access-changes`.
- The task spans `apps/server`, `packages/shared` and `apps/web` by the maintainer's choice (option B).

## Left to the builder

- File names and how the listener is wired into `createCollabServer`.
- The exact retry delay for a failed re-check.
- How the Playwright test changes a role: through the share dialog if 2.4 offers it, otherwise through the RPC the e2e helpers already use.
