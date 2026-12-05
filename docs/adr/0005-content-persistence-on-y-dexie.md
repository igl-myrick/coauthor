# Content persistence on y-dexie, in the metadata database

Status: accepted (maintainer, 2026-12-05)

Document content is persisted locally so it survives reloads and offline use. `CLAUDE.md` chose `y-indexeddb` behind a `packages/editor` interface and left a spike to evaluate `y-dexie`. Building that interface (task 1.2) found four flaws in `y-indexeddb` 9.0.12, last published in 2023:

- it never signals "synced" if the persistence is destroyed before loading, or if its database fails to open, so a caller waiting on it waits forever;
- `clearData()` does not wait for the database to be deleted;
- when another tab deletes a document's database, `lib0` closes this tab's connection, but `y-indexeddb` keeps writing each update to it, and every keystroke there throws `InvalidStateError` inside Yjs;
- a failed open leaves an unhandled rejection.

It also stores each document in its own IndexedDB database, so content can never be cleared in the same transaction as the document's metadata in Dexie. Leave, purge, pull and sign-out would each have to clear content after their metadata transaction commits, leaving a window in which one is gone and the other is not.

The spike (`docs/superpowers/specs/2026-12-05-y-dexie-spike-findings.md`) found none of these in `y-dexie` 4.4.0, and found that deleting a content row deletes its update rows in the same Dexie transaction, which rolls back with it.

## Decision

1. **`y-dexie` replaces `y-indexeddb`.** The `packages/editor` persistence interface stays the only way to reach it.
2. **Content lives in the metadata database.** `packages/editor` exports the content table's schema and the `y-dexie` addon; `packages/sync`'s `LocalDatabase` declares them. IndexedDB transactions cannot span databases, so this is what makes clearing transactional.
3. **Metadata and content are cleared in one transaction.** Leave, purge, revocation, a pull's `removed`, discarding a rejected create, and sign-out delete the metadata rows and call `clearPersistence` inside the same Dexie transaction. The rule "there is no transaction spanning Dexie and `y-indexeddb`" no longer holds. Creating a document still writes only the Dexie row first; content still initializes lazily.
4. **The caller's `Y.Doc` is bridged, not replaced.** `y-dexie` creates and owns the `Y.Doc` it persists, and destroys it when its last reference is released. `attachPersistence(db, doc, key)` keeps the caller's doc and mirrors updates between it and `y-dexie`'s. Tiptap and `HocuspocusProvider` bind to the caller's doc, so `y-dexie`'s lifecycle can never destroy a doc they hold.

## Consequences

- Each open document is held twice in memory, and each update is applied to both copies. Revisit (hand out `y-dexie`'s doc and release it after the editor and provider are torn down) if that becomes a problem.
- `packages/sync` depends on `packages/editor`'s persistence entry point (not the Tiptap schema), and the persistence functions take the database as an argument.
- The content table is part of `LocalDatabase`'s `version(1)`, which may still change until V1 ships (slice plan §3.3).
- Not verified by the spike, and checked where they first matter: Hocuspocus and Tiptap on a bridged doc (task 2.3), a failed database open, and performance under fast typing.

## Considered options

- **Keep `y-indexeddb`** with the workarounds from task 1.2. Rejected: it works, but every clear stays outside the metadata transaction, and the library is unmaintained.
- **Hand out `y-dexie`'s own `Y.Doc`** instead of bridging. One copy in memory, but releasing it destroys a doc Tiptap and Hocuspocus may still hold; the ordering burden falls on every caller.
- **A separate Dexie database for content.** Keeps `packages/editor` independent of `LocalDatabase`, but loses the transactional clear, which is the main reason to switch.
