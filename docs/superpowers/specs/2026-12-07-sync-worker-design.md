# Sync worker, online (task 1.5): design

Status: draft for maintainer approval · 2026-12-07

This is task 1.5 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It adds the sync worker to `packages/sync`. The worker pushes the outbox, applies push results, pulls changes, and handles resets. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. "1.4's design" means `docs/superpowers/specs/2026-12-06-repository-functions-design.md`, whose "For later tasks" section this design must honor.

**(call)** marks a decision the author made, not the maintainer.

## Intent

The repository functions (1.4) write to Dexie and queue outbox entries. Nothing sends those entries yet, and nothing brings other people's changes in. The worker does both, so that a document created on one device reaches the server and its collaborators. It unblocks the document list (2.2) and the editor (2.3). The editor connects to Hocuspocus only once a document's create has synced (spec §7.2), so the worker must push a new entry soon after it is written, not only on a timer.

## Goals

- **Push** (spec §6.3): send unsent and retried entries in `createdAt` order, at most 50 per batch, through `apply_mutations`. Increment `attempts` in the transaction that picks the batch, before sending (1.4's design, "Combining").
- **Apply push results** (spec §6.3, "Client handling of results"), including the three cases in 1.4's design where a pending entry changed a row it doesn't name.
- **Pull** (spec §6.4): page through `pull_changes`, applying each page and its new cursor in one Dexie transaction, with `removed` handling (metadata, grants, state, and both content docs via `clearPersistence`) and profile cleanup. Rows that pending entries protect are not overwritten.
- **Reset** (spec §6.5): on `reset_required`, push first, pull from cursor 0, and drop local metadata and content for every document not in the result, except documents that pending entries still protect.
- **When it runs:** on start, after each local write (see "Triggers"), on window focus, when the browser comes back online, and every 30 seconds while online (slice plan 1.5). Each run pushes and then pulls.
- **One worker per origin** (spec §6.1), with Web Locks, moved here from task 5.1 (maintainer, 2026-12-07). Every tab starts a worker, but only the one holding the lock runs. When that tab closes, another takes over.
- **Pausing:** when there is no valid session, syncing pauses. Local editing never depends on a valid session (`CLAUDE.md`).

## Non-goals

- **The Supabase client:** the web app adds the transport (see "Approach") in the task that first runs the worker (2.2).
- **Sync status UI** (5.2) and showing conflicts with dismiss and Retry/Discard (4.9). The worker writes `syncState` and `conflictReason`, and the UI reads them.
- **Losing write access while offline** (5.3) and **sign-out with unsynced changes** (5.4).
- **Hocuspocus and document content sync:** the worker only clears content on removal.

## Anti-goals

- **Silently dropping a change.** Every entry ends either in an applied result or in a row marked `conflict`. A transport failure leaves the entry in the outbox.
- **A pulled value overwriting a local change that hasn't been pushed** (spec §6.4), including on the rows that 1.4's design lists.
- **Role logic in TypeScript.** The worker never decides what the user may do. It applies what the server returns.
- **A Supabase import in `packages/sync`.**

## Approaches (maintainer picked A, 2026-12-07)

|                | Approach                                                                                                                                                                                                                                   | Trade-off                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (chosen)** | The worker takes a small **transport** interface (push a batch, pull a page), and the app implements it with supabase-js. Integration tests in `packages/db-tests` implement it with the local Postgres connection, as the signed-in user. | No new dependency, and `packages/sync` stays independent of Supabase. Unit tests use a fake server, and integration tests run the real RPCs before any UI exists. |
| B              | `packages/sync` imports `@supabase/supabase-js` and calls the RPCs itself.                                                                                                                                                                 | Tested against the real server path directly, but needs a dependency approval, and ties the package to the Supabase client.                                       |

## Design

### Public API

```ts
type SyncTransport = {
  /** Calls `apply_mutations`. Resolves with the results in batch order. */
  push(batch: PushBatch, signal?: AbortSignal): Promise<PushResults>;
  /** Calls `pull_changes`. */
  pull(cursor: number, limit: number, signal?: AbortSignal): Promise<PullResponse>;
};

class SyncAuthError extends Error {} // the transport throws it when there is no valid session

function createSyncWorker(
  db: LocalDatabase,
  transport: SyncTransport,
  options?: SyncWorkerOptions,
): SyncWorker;

type SyncWorker = {
  start(): void; // runs once now, then on the triggers below
  stop(): Promise<void>; // removes triggers; waits for a run in progress to finish
  syncNow(): Promise<void>; // runs once (or joins the run in progress) and resolves when done
  readonly health: SyncHealth; // how syncing is going (5.2, below)
  onHealthChange(listener: () => void): () => void; // returns the unsubscribe function
};
```

Options, all optional and mainly for tests: `intervalMs` (default 30 000), the times 5.2 added (`requestTimeoutMs`, `retryMs`, `announceMs`, `healthExpiryMs`), `pullLimit` (default 500, the server's default), `locks` (default `navigator.locks`; see "One worker per origin"), and `events` (an `EventTarget` for `focus` and `online`, default `globalThis` when it is a window, else none). **(call)**

`syncNow` resolves even when the run fails. Failures are recorded on the entries (`lastError`) and in the worker's state, and are not thrown at the caller, since every trigger calls it in the background. It rejects only when the database is closed. **(call)**

The transport throws `SyncAuthError` for a missing or expired session, and any other error for anything else (network down, server error).

### One worker per origin

`start()` calls `navigator.locks.request(name, callback)` and returns at once. The callback runs when this tab gets the lock and returns a promise that settles only on `stop()`, so the lock is held for the worker's lifetime and released when the tab closes. Only while holding the lock does the worker set up its triggers and run. `syncNow()` in a tab that doesn't hold the lock resolves at once without running, since the holder already watches the shared outbox. **(call)**

- **Lock name:** `coauthor-sync:${db.name}`. The local database is per user (spec §5), so a lock per database name never lets two workers share one database. **(call)**
- **`stop()`** removes the triggers, waits for a run in progress, then releases the lock. If the worker is still waiting for the lock, it withdraws the request (with an `AbortSignal`).
- **Tests:** the lock manager is an option (`locks`, default `navigator.locks`), so unit tests can pass a fake and check takeover. If neither is available, `start()` throws, since running unlocked is what this section prevents. **(call)**

This also covers the case the builder check found, of two tabs resetting at once. Only one worker ever runs a reset.

### A run

A run is: push until no sendable entries are left, then pull until `has_more` is false. Only one run happens at a time. A trigger during a run sets a "run again" flag, so a write made during a run is pushed by one more run right after it, never lost and never run in parallel. **(call)**

At the start of a run the worker reads `syncMeta.userId`. If there is none, the run does nothing. Each transaction that applies server data checks that `userId` is unchanged, and the run stops without writing if it changed (signed out or switched user mid-run). **(call)**

### Triggers

- `start()`, every `intervalMs` while `navigator.onLine` is not `false`, `focus`, and `online`.
- **A local write.** The worker watches the outbox with Dexie's `liveQuery`, which also sees writes from other tabs. When an entry with `attempts === 0` appears that the previous check did not see (compared by `mutationId`, so a write landing just after a batch is picked is not missed), it schedules a run after a short delay (100 ms), so a burst of writes goes out as one batch. **(call)** Without this, a new document would wait up to 30 seconds to sync before the editor could connect (spec §7.2).
- **After a failed run**, one more follows 5 seconds later (changed 2026-12-29, [sync status design](2026-12-29-sync-status-design.md)). After a second failure in a row, the next run waits for the next trigger. A run that starts sooner takes the retry's place, and a paused or offline worker doesn't retry.

### Pausing on a missing session

When the transport throws `SyncAuthError`, the run stops, and the worker is **paused**: it ignores the interval, the outbox trigger and the retry until a run works or `syncNow()` is called, in any tab, which the app does when the session is refreshed or the user signs in again (1.8). Focus and online also try one run, which ends at once while the session is still missing. Entries picked for a batch that failed this way get `lastError` and stay in the outbox. **(call)**

Two changes since 5.2 (2026-12-29, [sync status design](2026-12-29-sync-status-design.md), §2):

- **A run that works ends the pause**, whatever started it. Before, one started by focus or by coming back online could work while the regular runs stayed off.
- **A token that couldn't be refreshed because the server is unreachable doesn't start one.** The Supabase transport throws an ordinary error for it, so syncing goes on trying.

### How syncing is going (5.2)

Added 2026-12-29 ([sync status design](2026-12-29-sync-status-design.md), §2). The worker keeps one state, `health`, for the rail:

| State     | When                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------- |
| `unknown` | Stopped, nothing heard yet, or nothing for 3 minutes in a tab without the lock. A first failure from here stays `unknown` |
| `working` | The last run worked, or only one has failed since                                                                         |
| `failing` | Two runs in a row failed                                                                                                  |
| `paused`  | The server refused the session                                                                                            |

- A failure while the browser is offline doesn't count. Coming back online forgets earlier failures and turns `failing` into `unknown`; a run already in progress then doesn't count either, if it fails.
- A run that ends because the user changed or signed out says nothing.
- **Between tabs:** the worker holding the lock posts its state on the channel `syncNow` uses, after every run, every minute, and when asked. The others ask on starting and take what they hear.

### A time limit on requests (5.2)

Added 2026-12-29 ([sync status design](2026-12-29-sync-status-design.md), §5). Each push batch and each pull page is given up after 30 seconds, the time to get the session included. The worker sets the limit, so it holds for any transport, and aborts the `signal` it passed. Giving up is an ordinary failed run: the entries stay in the outbox and are sent again with the same `mutationId`s, and a late answer is ignored.

### Push

1. **Pick a batch**, in one read-write transaction over `outbox`: the first 50 entries in `createdAt` order. Increment each one's `attempts`. This runs even for entries already sent once (`attempts > 0`) whose result never came back: they are re-sent with the same `mutationId`, and the server replays the stored result (spec §4.9). **(call)**
2. **Send** it with `transport.push`. On a transport error, write `lastError` to each entry in the batch and stop the run (the entries stay; `attempts` stays incremented, so they are never combined again).
3. **Apply the results** in one read-write transaction, in batch order (below). The worker checks that each result's `mutation_id` matches its entry and that the lengths match. A mismatch is treated like a transport error, and nothing is applied. **(call)**
4. Repeat while entries remain.

Since entries are only removed when their result is applied, a batch that fails is sent again first in the next run, so order is preserved.

### Applying a push result

For each entry and its result, in one transaction per batch:

1. **Remove the entry** from the outbox.
2. **Find the row the result is for**, from the result's `row` or, if that is `null`, from the entry:
   - `document.*`: the document with the entry's `entityId`.
   - `grant.*`: the grant by `(resource, principal)`. For a `grant.transferOwnership`, that is the new owner's grant.
   - `userState.*`: the signed-in user's state row for the document.
3. **Is the row still protected?** It is if another outbox entry still protects it ("Protected rows" below). If so, the result's row is not written. A later result or pull will carry a newer server row (spec §6.3: "kept as the row's server base"). **(call: the base is discarded rather than stored. Dexie has no column for it, and nothing reads it; the only use would be `baseVersion`, which never decides a rejection.)** A rejected result still marks the local row `conflict` with its reason.
4. **Otherwise, write it:**
   - **Applied, row present:** replace the local row with the server row, `syncState: 'synced'` (unless the row is in `conflict`; see below). For a grant, adopt the server's `id` (spec §5).
   - **Applied, row `null`:** remove the local row. For a document, also clear its grants, the user's state row and both content docs, as for `removed` in a pull.
   - **Rejected, row present:** replace the local row with the server row, marked `syncState: 'conflict'` and `conflictReason`. The user sees the server's value with the reason their change didn't apply. **(call)**
   - **Rejected, row `null`:** the caller can no longer see the row. For a document entry this means the document was purged or the user lost access, and the device clears it exactly as for `removed` in a pull. That is spec §2's rule: a user whose access is revoked has their "device clear metadata and local content on its next pull". The one exception is a rejected **`document.create`**, which the server never had. It stays local, marked `conflict` with its reason, with its content, for 4.9's "Retry" and "Discard". For a grant or state entry, the local row is removed. **(call)**
   - **Stale rows.** A re-sent entry whose first result was lost gets back the row stored when it was first applied (`applied_mutations`), which may be older than what the device already has. A result row whose `version` is lower than the local row's is not written. Personal state has no `version`; the held cursor (see "Pull") brings the newer server copy back on the next pull. **(call)**
5. **Follow-on rows** (1.4's design, "For later tasks"):
   - **`document.create`:** its owner grant follows the document. Applied: the grant becomes `synced` (its server copy arrives in the next pull). Rejected: the grant is marked `conflict` with the same reason.
   - **`grant.transferOwnership`:** once it resolves, the previous owner's grant stops being protected. Its server copy arrives in the pull that follows the push in the same run.
   - **`document.purge` and `grant.leave`:** applied, the document stays removed (nothing to write; any row the result carries is ignored). Rejected, the document must come back (1.4's design, option A). No ordinary pull can bring it back, though. The server row didn't change, so its `change_seq` is below the cursor, and a leave's result carries the user's own grant, not the document. So a rejected purge or leave **sets the stored cursor to 0** in the same transaction, and the next pull fetches everything the user can see. That pull is applied like any other, with nothing dropped. The returned document is then marked `conflict` with the rejection's reason. To know which document to mark, the worker keeps the ID and reason under a `syncMeta` key, `restoreConflicts`, until that pull marks them. **(call: rare, and a full pull is cheap at V1 sizes. `SyncMeta` gains one key. That is a type in `packages/sync`, not a Dexie schema change, since `syncMeta` is keyed by `key` only.)**

> **Replaced by 4.9 (2026-12-16):** rejected changes are kept in their own table, not on the row, and `restoreConflicts` is gone. `conflict` is used only for a rejected create. Where this document says otherwise, `docs/superpowers/specs/2026-12-16-rejected-changes-design.md` applies.

**Nothing in the worker clears `conflict`.** A row in `conflict` keeps `syncState: 'conflict'` and its `conflictReason` when a later result or a pull writes new server values to it. Only the user's dismissal (4.9) clears it, as spec §6.3 says ("until the user dismisses it") and as 1.4's repository functions already do. A later rejection replaces the reason with the newer one. **(call)**

### Protected rows

A row is protected while any outbox entry protects it. A pulled value never overwrites a protected row, and a push result writes to it only through its own entry's result. These entries protect rows:

| Entry                                   | Protects                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| any `document.*`                        | the document                                                                                     |
| `document.create`                       | also its owner grant (grant `entityId` built from the document and the user)                     |
| `document.purge`, `grant.leave`         | the document, all its grants, and the user's state row: none of them may be written back locally |
| any `grant.*` except leave and transfer | the grant its `entityId` names                                                                   |
| `grant.transferOwnership`               | the new owner's grant and the signed-in user's own grant on that document                        |
| any `userState.*`                       | the user's state row for that document                                                           |

Entries are matched by `[entity, entityId]` with a prefix query on the `[entity+entityId+op]` index, never by `entityId` alone (1.4's design). Within a push, "another entry" excludes the entries already applied in this batch.

### Pull

1. Read the cursor from `syncMeta` (0 if none).
2. `transport.pull(cursor, pullLimit)`.
3. On `reset_required`, run a reset (below).
4. Otherwise apply the page in one read-write transaction over every metadata table, `syncMeta`, `outbox` (read) and the content tables:
   - Convert every row with `toCamelKeys`, in one place.
   - **Documents, grants, user state:** put each, as `synced` (or keeping `conflict`, per "Nothing in the worker clears `conflict`"), unless it is protected. Grants are keyed by (resource, principal). A pulled grant replaces the local one and its `id` (spec §5).
   - **Removed IDs:** unless the document is protected, delete the document, its grants, the user's state row, and call `clearPersistence(db, id)`, which clears both content docs (spec §2, §6.4). This holds for a document in `conflict` too, except a rejected create (`changeSeq` null), which the server never had.
   - **Profiles:** put each (tombstones replace live profiles).
   - **Profile cleanup:** delete every cached profile other than the user's own that no local grant names as principal or `grantedBy` (revoked grants included). **(call: `grantedBy` is included, since spec §6.4 sends sharers' profiles for "shared by", so cleanup must keep them.)**
   - **Write the new cursor, unless the page skipped a protected row.** If it skipped any row (a pulled row or a removed ID), it applies the rest but keeps the old cursor, and the pull stops for this run. The next run pushes first, which resolves the protecting entries, and then pulls the same page again, now without skipping. **(call: without this, the cursor would move past the skipped server values and they would never arrive. A run pushes before it pulls, so protected rows during a pull are rare: a write made mid-run, or a push that failed.)**
5. Repeat while `has_more`.

The page and its cursor commit together, so a crash between pages repeats at most one page, and every write above is idempotent.

### Reset

On `reset_required`:

1. **Push.** If the push fails, stop the run without changing the cursor; the next run gets `reset_required` again. (Spec §6.5: unsynced entries are "kept and pushed first".)
2. **Pull from cursor 0**, through every page, applying each page as a normal pull does and collecting the IDs of the documents returned. **The stored cursor is not advanced** during these pages. **(call)**
3. **Finish**, in one transaction after the last page: drop every local document not returned, with its grants, state row and content (`clearPersistence`), except documents that are protected and rejected creates (`conflict` with `changeSeq` null). Then write the final cursor. "Returned" means present in some page's `documents` and not in a later page's `removed`. **(call)** If a page skipped a protected row, the reset doesn't finish this run, and the next run starts it over.

The cursor stays below the horizon until step 3 commits. So if the run stops partway, the next run is told to reset again and starts over from 0. The pages already applied are applied again, which is harmless, and no document that should be dropped survives a broken reset. The collected IDs live only in memory. **(call)**

### Errors and state

- A transport error ends the run. It is recorded as `lastError` on the entries it affected and as the worker's last error. Nothing is thrown at callers of `syncNow`.
- Applying a page or batch that fails (a Dexie error) rolls back that transaction and ends the run. The batch's entries stay in the outbox, so they are re-sent; the page is re-pulled from the old cursor.

### Files

- `packages/sync/src/transport.ts`: `SyncTransport`, `SyncAuthError`.
- `packages/sync/src/push.ts`: picking a batch and applying results.
- `packages/sync/src/pull.ts`: applying pages, profile cleanup, reset.
- `packages/sync/src/protection.ts`: which rows pending entries protect.
- `packages/sync/src/worker.ts`: `createSyncWorker`, runs, triggers, pausing.
- Tests next to each file (Vitest and `fake-indexeddb`, with a fake transport).
- `packages/sync/src/index.ts`: exports `createSyncWorker`, `SyncWorker`, `SyncWorkerOptions`, `SyncTransport`, `SyncAuthError`.
- `packages/db-tests/src/sync-worker.test.ts`, plus a transport over the existing `asUser` helper. This adds `@coauthor/sync` (workspace) and `fake-indexeddb` (already approved and installed in `packages/sync`, same version) as dev dependencies of `packages/db-tests`. **(Flagged: a new dev dependency for that package, though not a new library.)**

- `packages/sync/src/records.ts`: `SyncMeta` gains the `restoreConflicts` key.

No migration, no Dexie version change, no shared-type change.

## Tests

**Unit (fake transport):**

- A batch is picked in `createdAt` order, at most 50, with `attempts` incremented before `push` is called. Combining does not touch a picked entry while it is in flight.
- Each result case in "Applying a push result": applied and rejected, row and `null`, row protected or not, for each entity.
- The three follow-on cases: create and its owner grant, transfer and the previous owner's grant, purge and leave.
- A transport error leaves every entry, with `lastError`; the next run re-sends the same `mutationId`s first.
- Mismatched results apply nothing.
- Pull: protected rows are not overwritten; `removed` clears metadata and both content docs in one transaction, except for protected documents; profile cleanup keeps the user's own profile and profiles named by revoked grants and `grantedBy`; the cursor commits with its page.
- Reset: push first; documents not returned are dropped, protected ones and rejected creates are kept.
- Lock: of two workers on one database, only the lock holder runs or reacts to triggers; after the holder stops, the other takes over and runs.
- Runs: one at a time; a write during a run causes exactly one more run; a user switch mid-run writes nothing; `SyncAuthError` pauses until `syncNow` or a run that works.
- Triggers, with fake timers: start, interval, focus, online, and an outbox write (debounced into one run).

**Integration (`packages/db-tests`, local Supabase):** two users, each with a local database and a transport that calls the real RPCs as that user.

- A creates and renames a document, shares it with B; after both sync, B has the document, both grants and A's profile.
- A rejected mutation (B, an editor, trashes the document) ends as a `conflict` row with `forbidden`, and the server's row.
- A revokes B; B's next sync removes the document and its content.
- A purges a document while B has an unsent rename; B's sync ends with the document removed.
- An entry whose result was lost (push sent, response dropped by the test transport) is re-sent and resolves once.
- Reset: B loses access to a document, its revoked grant is hard-deleted and the horizon raised above B's cursor, and B's sync then drops the document. The transport runs on its own committed connections, so these changes are committed and undone after the test, as `pull.test.ts` does, not made in a rolled-back transaction. **(call)**
- A rejected leave (a document's owner can't leave) restores the document as a `conflict` row through the full pull.

## Maintainer decisions

- **2026-12-07:** the transport interface (approach A), with integration tests in `packages/db-tests`.
- **2026-12-07:** one worker per origin (Web Locks) moves from task 5.1 into this task.

## Left to the builder

- Internal helper shapes, transaction scoping beyond what is stated above, and test fixtures.
- Error messages and the shape of the worker's last-error state.
- The exact debounce delay for the outbox trigger.
