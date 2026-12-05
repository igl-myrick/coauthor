# Content persistence on y-dexie (task 1.2): short design

Status: approved by the maintainer · 2026-12-05

Task 1.2 of the V1 slice plan, redone on `y-dexie` per `docs/adr/0005-content-persistence-on-y-dexie.md` after the spike (`docs/superpowers/specs/2026-12-05-y-dexie-spike-findings.md`). The first build on `y-indexeddb` (branch `feat/content-persistence`, never pushed) is superseded; its interface, tests and review findings carry over. "The spec" is `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`.

Decisions marked **(call)** were made by the author, not the maintainer.

## Intent

Document content survives reloads and offline use, and is removed in the same Dexie transaction as the document's metadata when a document is left, revoked or purged, or the user signs out (ADR 0005). Every other package reaches `y-dexie` only through this interface.

## Goals

- `packages/editor` provides the content table's schema, the `y-dexie` addon, and `attachPersistence`, `clearPersistence`, `clearAllPersistence`, all taking the database.
- `packages/sync`'s `LocalDatabase` declares the content table, so a clear can join a metadata transaction.

## Non-goals

- Calling the clears from leave, purge, pull or sign-out (1.4, 1.5, 2.x).
- Hocuspocus and Tiptap on a bridged doc (2.3).

## Approaches

Approach chosen by the maintainer (2026-12-05): `y-dexie`, bridged, content table in the metadata database (ADR 0005 lists the alternatives). Within it:

|                      | Where the persistence code lives                                                                                                                                                  | Trade-off                                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (chosen, call)** | `packages/editor` exports the schema fragment, addon and functions from a separate entry point, `@coauthor/editor/persistence`; `packages/sync` imports them into `LocalDatabase` | Keeps `CLAUDE.md`'s "persistence goes through `packages/editor`". The entry point imports no Tiptap, so `packages/sync` doesn't load the editor schema. Dependency runs one way: sync → editor. |
| B                    | Move persistence into `packages/sync`, next to `LocalDatabase`                                                                                                                    | Simpler imports, but contradicts `CLAUDE.md` and ADR 0005 and puts Yjs bridging in the metadata package.                                                                                        |

## Design

**Exported from `@coauthor/editor/persistence`** (and nowhere else imports `y-dexie`):

- `CONTENT_STORES = { contents: 'key, doc: Y.Doc' }`: the schema fragment `LocalDatabase` spreads into `version(1).stores()` **(call: table and property names)**.
- `contentAddon`: `y-dexie`'s addon, for `LocalDatabase`'s `addons`.
- `type ContentRow = { key: string }` and `type ContentDatabase = Dexie & { contents: Table<ContentRow, string> }`.
- `contentTables(db: ContentDatabase): Table[]`: the tables a transaction must include for `clearPersistence` to join it (the content table and `y-dexie`'s updates table for it) **(call)**.

**Keys.** `{uuid}` and `{uuid}:comments`, lowercase, as in 1.2's first build; anything else throws before anything is written.

**`attachPersistence(db, doc, key): PersistenceHandle`**, with `PersistenceHandle = { whenSynced: Promise<void>; detach(): Promise<void> }` as before:

- Ensures the content row exists (`y-dexie` destroys a doc whose row is missing), gets `y-dexie`'s doc for it, loads it, then **bridges**: applies each side's state to the other and mirrors later updates both ways, tagging its own applications so they don't echo.
- `whenSynced` resolves once the stored state is in the caller's doc. It **rejects** if the handle is detached first, or if loading fails; it never hangs (carried over from 1.2's review). A caller that never awaits it sees no unhandled rejection.
- `detach()` stops mirroring and releases `y-dexie`'s doc; idempotent. Stored content stays.
- **When the content row is deleted** (this tab, another tab, or a transaction that committed), `y-dexie` destroys its doc; the handle detaches, so later edits to the caller's doc neither throw nor recreate the row.
- **When the caller's doc is destroyed**, the handle detaches (carried over from 1.2's review).

**`clearPersistence(db, documentId): Promise<void>`**: deletes the rows for `{id}` and `{id}:comments`, and with them their update rows. Inside a Dexie transaction that includes `contentTables(db)`, it joins that transaction and rolls back with it; outside one, it runs on its own. Throws for an ID that isn't a lowercase UUID.

**`clearAllPersistence(db): Promise<void>`**: clears the content table and its update rows. Like `clearPersistence`, it joins a surrounding transaction.

**`LocalDatabase` (`packages/sync`)**: adds `contentAddon` and spreads `CONTENT_STORES` into its `version(1)` stores (editable until V1 ships). `packages/sync`'s schema test lists the content table and `y-dexie`'s updates table.

## Testing

Vitest, `fake-indexeddb`, Yjs only, against a `LocalDatabase`-shaped test database:

- From 1.2's first build, re-pointed: restore in a later doc; content and comments apart; invalid keys rejected; detach idempotent; clear removes both; clearing a never-stored document resolves; clear while attached stops saving; another tab's clear (a second database instance) detaches without throwing; `whenSynced` rejects when detached before loading and when the doc is destroyed.
- New: inside a transaction with a metadata table, `clearPersistence` and a metadata delete both commit, or both roll back, **including the update rows**; `clearAllPersistence` leaves metadata tables alone.
- `packages/sync`: the store list includes the content tables.

## Dependencies to approve

- `packages/editor`: `y-dexie@4.4.0` and `dexie@4.4.7` (runtime; `dexie` is already approved and pinned in `packages/sync`), `fake-indexeddb@6.2.8` (dev). `y-indexeddb` is not added.
- `packages/sync`: `@coauthor/editor` (`workspace:*`).

## Left to the builder

- The bridge's internals, including how it tags its own updates.
- Whether `whenSynced` rejects with `y-dexie`'s error or a wrapped one, as long as the message says why.
