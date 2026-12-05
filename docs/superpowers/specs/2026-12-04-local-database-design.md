# Local database (task 1.3) — short design

Status: approved by the maintainer · 2026-12-04

Task 1.3 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`): a UUIDv7 generator in `packages/shared`, and in a new `packages/sync` the Dexie schema (spec §5, `version(1)`) and the one snake_case ↔ camelCase conversion (spec §6.3). "The spec" is `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`.

Decisions marked **(call)** were made by the author, not the maintainer.

## Intent

Every later sync task (1.4 repository functions, 1.5 sync worker, 2.2 document list) reads and writes this database, and every synced entity needs a client-generated ID. This task fixes the local shapes once so those tasks build on them instead of each inventing their own.

## Goals

- `uuidv7()` in `packages/shared`, used for every client-generated ID.
- `packages/sync` with a typed Dexie database matching spec §5, created by a factory so tests get a fresh database each.
- Local record types derived from the server row types in `packages/shared`, plus the client-only sync fields.
- One shallow key converter, both directions, used at the wire boundary.

## Non-goals

- Repository functions, the outbox writes, coalescing (1.4). The outbox _table and entry type_ are in scope; writing to them is not.
- Push, pull, the sync worker (1.5); the app's database instance (2.x); `dexie-react-hooks` (2.2).

## Approaches (maintainer picked A, 2026-12-04)

|                | Approach                                                                                       | Trade-off                                                                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (chosen)** | Derive camelCase types with a mapped type `CamelKeys<Row>`; one generic converter renames keys | One conversion, as §6.3 asks; a new column reaches Dexie types with no edit, and the existing `*_ROW_KEYS` test catches drift. Types are less readable in tooltips. |
| B              | Hand-written record types and one mapper per entity                                            | Readable, but four copies to keep in step; a forgotten column is silently dropped.                                                                                  |
| C              | Store snake_case in Dexie                                                                      | Ruled out by spec §5 and the wire-format decision (spec §12).                                                                                                       |

## Design

**UUIDv7 (`packages/shared/src/uuid.ts`)** **(call)**: hand-written, no dependency. 48-bit Unix-ms timestamp, version `7`, variant `10`, the remaining 74 bits from `crypto.getRandomValues`. No monotonic counter within a millisecond: nothing orders by ID (the outbox orders by `createdAt`). Returns the lowercase hyphenated form Postgres returns.

**Key conversion (`packages/shared`)** **(call: shared, so the type and the function live together)**:

- Types `SnakeToCamel<S>`, `CamelKeys<T>`, and their inverses.
- `toCamelKeys(obj)` / `toSnakeKeys(obj)`: **shallow** — top-level keys only. Shallow is required, not just simpler: a push entry is a snake_case envelope around a camelCase `payload` (spec §6.3), so a deep conversion would corrupt payloads. Callers convert each row and each envelope separately.

**Records (`packages/sync/src/records.ts`)**:

- `DocumentRecord = CamelKeys<DocumentRow> & SyncFields`, likewise `AccessGrantRecord`, `DocumentUserStateRecord`. `ProfileRecord = CamelKeys<ProfileRow>` (profiles are never written by the client, so no sync fields) **(call)**.
- `SyncFields = { syncState: 'synced' | 'pending' | 'conflict'; conflictReason?: RejectionReason }` — the reason the spec says a conflict row carries (§6.3) **(call: field name)**.
- `OutboxEntry` per spec §6.1, as a union over ops so `payload` is `MutationPayloads[op]`, not `unknown` **(call)**.
- `SyncMeta = { key: 'cursor'; value: number } | { key: 'userId'; value: Uuid }`.

**Database (`packages/sync/src/database.ts`)**:

- `class LocalDatabase extends Dexie` with typed tables; `createLocalDatabase(name)`. No module-level singleton: the app creates the one instance it uses.
- One database per origin, not per user; the signed-in user is `syncMeta.userId`, and switching users clears it (spec §5) **(call: reading of §5)**.
- `version(1).stores(...)` exactly as spec §5 (as updated below for boolean indexes).

## Boolean indexes (maintainer, 2026-12-04)

**Spec §5 indexed `starred` and `archived`, which are booleans.** IndexedDB cannot index booleans: rows whose value is `true` or `false` are left out of the index, so `where('starred').equals(true)` always returns nothing. Options were to drop the two indexes or store `0`/`1` locally.

**Decision: drop both indexes.** Starred and Archived views read one user's state rows (`where('userId')`) and filter in memory; the set is small, and the record type stays identical to the server row. `documentUserState` becomes `'[userId+documentId], userId, lastOpenedAt, syncState'`, and spec §5 is updated to match with a one-line note. (`version(1)` may still be edited until V1 ships, slice plan §3.3.)

## Testing

Vitest; `fake-indexeddb` for the database.

- UUIDv7: version and variant bits, timestamp round-trips, IDs from later milliseconds sort after earlier ones, format accepted by a strict UUID regex.
- Converter: each `*_ROW_KEYS` row converts to the camelCase keys its record type names and back; payload keys inside an envelope are left alone.
- Database: opens with the spec §5 stores; grants are keyed by `[resourceType+resourceId+principalType+principalId]` (a second put with a different `id` replaces, not duplicates); round-trip of each record type; `documentUserState` has no `starred` or `archived` index.

## Dependencies to approve

- `packages/sync`: `dexie` (runtime), `fake-indexeddb` (dev). Pinned exactly at the newest version the 7-day `minimumReleaseAge` allows.
- `dexie-react-hooks` is deferred to task 2.2, where it is first used.

## Left to the builder

- File names within each package beyond those named; test layout.
- Exact helper type implementation, as long as `CamelKeys<DocumentRow>` resolves to plain readable keys.
