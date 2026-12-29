# Saves from two servers (task 5.14)

Status: approved by the maintainer · 2026-12-29

**(call)** marks a decision the author made, not the maintainer. "The spec" means the [architecture spec](2026-12-01-domain-model-and-database-design.md).

## Why

Each save replaces a document's stored state with what one server holds in memory. That is safe with one server, but a deploy runs two: Render's docs describe the old one running for about a minute after the new one takes over.

If Ana edits on the old server and leaves, and Ben then edits the same document on the new one, the new server's save drops Ana's edit. Reproduced on 2026-12-28 with two in-process servers: the database ended with Ben's text only.

Ana's device still has the edit, but marked as uploaded, so it goes back only if Ana opens the document there.

## Goals

- Nothing a server has saved is dropped by another server's save.
- Whoever has the document open sees what the other server saved, at their server's next save.

## Non-goals

- Seeing each other's typing live across servers. That needs Hocuspocus's Redis extension, a new dependency (spec, "Multiple Hocuspocus instances").
- Running more than one server on purpose.

## Anti-goals

- A save that takes back a deletion, or writes to a document in Trash or deleted forever.

## Approaches (maintainer picked A, 2026-12-29)

|                                              | How                                                                              | Trade-off                                                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **A. Merge into the open document (chosen)** | Under a lock, read the stored state, merge it into the open document, save that. | One more read and merge a save.                                                  |
| B. Merge only what is saved                  | The same, but the open document stays as it was.                                 | Nothing is lost, but nobody sees the other edits until the document is reopened. |
| C. Sync the servers through Redis            | Servers pass every edit to each other.                                           | Live, but a new dependency and service for about a minute a deploy.              |

## Design

A save is one transaction, as `collab_server`:

1. `pg_advisory_xact_lock` on the document's name, so two servers can't both read before either writes. It also covers a document with nothing stored yet, where there is no row to lock. Content and comments lock separately.
2. Read the stored state, in a statement of its own, so it sees what the lock's last holder committed.
3. Apply it to the open `Y.Doc`. Yjs merges in any order and keeps deletions. Open connections get what was new, as with any edit.
4. Encode the document and store it through `store_document_content`, which still writes nothing in Trash or after a purge.

The merge carries the origin `{ source: 'local', skipStoreHooks: true }`, so Hocuspocus doesn't schedule another save for it: this save has it already. That also keeps a merge at shutdown from putting the shutdown off.

**No migration.** The lock is built into Postgres and `collab_server` may already take it (checked).

**Always encoded after the merge (call).** Hocuspocus's Database extension encodes the state before calling `store`. That copy isn't used, even when the merge brought nothing: an edit can arrive while the save waits for the lock, and the stored state may already have it. The cost is a second encoding.

**The holder is limited, not whoever waits (maintainer, 2026-12-29).** A save that gave up waiting would be tried again only at the next edit, and at a shutdown never. Instead, the save's transaction sets `idle_in_transaction_session_timeout` to 30 seconds: if a server freezes or loses its network while it holds the lock, Postgres ends that transaction and the other server's save goes on. Without it, Postgres might not notice for hours, and each waiting save holds one of the server's four database connections. A server that recovers after that finds its own save failed (see Limits).

## Losing a database connection (added while building)

Testing the 30-second limit showed two problems the server already had with postgres.js:

- **A connection lost during a transaction crashed the server.** postgres.js still sends the commit or rollback, and throws where nothing can catch it. `asCollabServer` now stops it from sending either, so only that call fails. A connection that was reset, not closed, left its place in the pool stuck for good, for the same reason and with the same fix.
- **A connection lost during a query kept the server from shutting down.** Closing the pool waited forever. It now has a limit of 1 second, like the server's other pools.

## Cost

Merging 20,000 paragraphs (1.9 MB) took 72 ms and encoding them 18 ms, during which the server does nothing else. Typical documents are far smaller.

## Limits

- During the overlap, each side sees the other's edits only once the other server has saved and their own server saves after that.
- A save that fails isn't tried again until the next edit, as before 5.14. If the last person leaves before then, the edit is gone from the server until they open the document again. If nobody is connected any more, the document stays in memory and the server can't finish shutting down until the host ends it. Fixed in 5.15 ([design](2026-12-29-retry-failed-save-design.md)).
- The 30 seconds count only while Postgres waits for the server. One that freezes while it is being sent a large stored state keeps its lock until the network gives up.
- The release that ships this still has the risk once, because the old server saves without the lock or the merge.

## Tests

Vitest against local Supabase:

- Two servers, for content and for comments: Ana edits on one and leaves, Ben edits on the other. Both edits are stored, and Ben sees Ana's.
- Two saves at once of a document with nothing stored yet: both are kept.
- A deletion one server saved isn't undone by the other's save.
- A server that goes silent while saving: its lock is released, and the other's save goes on.
- A database connection lost during a query, or before the commit, fails only that call. The pool goes on, and closing it doesn't hang.
- A merge doesn't save again, and a shutdown whose last save merges something finishes without waiting.
- Trash: the existing test still passes. Purged: a save writes nothing.

No Playwright test **(call)**: a browser test can't run two servers over one deploy, and the app doesn't change.

No dependency, migration, document schema or Electron change.
