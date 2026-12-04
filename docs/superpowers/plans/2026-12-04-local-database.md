# Local Database Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A UUIDv7 generator and the one snake_case ↔ camelCase key conversion in `packages/shared`, and a new `packages/sync` holding the typed Dexie database of spec §5 (`version(1)`).

**Architecture:** `packages/shared` gains two small pure modules: `uuid.ts` and `keys.ts` (the `CamelKeys<T>` mapped type and a shallow converter in each direction). `packages/sync` derives its local record types from the server row types with `CamelKeys`, adds the client-only sync fields, and defines a `Dexie` subclass created by a factory, so each test opens its own database under `fake-indexeddb`.

**Tech Stack:** TypeScript, Dexie 4 (`dexie@4.4.7`), `fake-indexeddb@6.2.8` (dev), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-local-database-design.md` (approved), building on `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` §5, §6.1, §6.3 and task 1.3 of `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`.

## Global Constraints

- Work on branch `feat/local-database`, created from `main`. Never commit to `main` or touch `production`.
- Install only `dexie@4.4.7` (runtime) and `fake-indexeddb@6.2.8` (dev) in `packages/sync`, pinned exactly (`saveExact` is on). These are the newest versions pnpm's 7-day `minimumReleaseAge` allows on 2026-12-04; if install refuses one, take the newest it allows and say so. The maintainer approved these by approving the design. Not `dexie-react-hooks` (task 2.2).
- `packages/shared` gets no dependency.
- `packages/sync` follows the "Adding a package" recipe (`docs/superpowers/plans/2026-12-01-monorepo-skeleton.md`, Task 3): name `@coauthor/sync`, `exports { ".": "./src/index.ts" }`, scripts `typecheck` and `test`, `tsconfig.json` extending the base with `"lib": ["ES2023", "DOM"]` (Dexie's types use DOM IndexedDB types), and `"@coauthor/shared": "workspace:*"` in `dependencies`.
- Dexie stores, verbatim (spec §5 as amended 2026-12-04):
  ```ts
  documents: 'id, changeSeq, contentEditedAt, deletedAt, purgedAt, syncState',
  accessGrants: '[resourceType+resourceId+principalType+principalId], id, [resourceType+resourceId], principalId, syncState',
  documentUserState: '[userId+documentId], userId, lastOpenedAt, syncState',
  profiles: 'id',
  outbox: 'mutationId, createdAt, [entity+entityId+op]',
  syncMeta: 'key',
  ```
- Key conversion is **shallow**: top-level keys only. Push entries are snake_case envelopes around camelCase `payload`s (spec §6.3).
- No module-level database instance; no repository functions, outbox writes, push or pull (tasks 1.4 and 1.5).
- Named exports only. No `any`.
- At the end, `pnpm typecheck && pnpm lint && pnpm test` passes (`pnpm supabase start` running, for `packages/db-tests`) and `pnpm format:check` is clean.

## Review Focus

1. **The server rejects client IDs.** `apply_mutations` checks IDs with `public._is_uuidv7`; an ID with a wrong version or variant nibble is `invalid` and every create fails. Expected: `_is_uuidv7(uuidv7())` is true. Task 1, Step 5 checks it against local Postgres.
2. **Many IDs in one millisecond** (a pull applying a page, a burst of creates). Expected: all distinct and all valid. Task 1, test `stays valid and unique within one millisecond`.
3. **A server newer than the client sends a column this client doesn't know.** Expected: the converter camelCases it and passes it through; nothing throws. Task 2, test `passes unknown keys through`.
4. **A push envelope converted to snake_case.** Expected: `payload`'s camelCase keys (`allowCopies`, `ownerGrantId`) are untouched. Task 2, test `leaves nested objects alone`.
5. **Indexed fields that are null** (`deletedAt`, `contentEditedAt`, `lastOpenedAt`, almost always null at first). Expected: the row stores fine and is simply absent from that index, which later list queries rely on. Task 3, test `leaves rows with a null indexed field out of that index`.

---

### Task 1: UUIDv7

**Files:**

- Create: `packages/shared/src/uuid.ts`, `packages/shared/src/uuid.test.ts`
- Modify: `packages/shared/src/index.ts` (add `export * from './uuid';`)
- Modify: `packages/db-tests/src/foundation.test.ts` (one test in the existing `uuidv7` describe)

**Interfaces:**

- Produces: `uuidv7(now?: number): Uuid` — `now` is Unix milliseconds, default `Date.now()`; returns the lowercase hyphenated form (`xxxxxxxx-xxxx-7xxx-[89ab]xxx-xxxxxxxxxxxx`).

- [ ] **Step 1: Write the failing tests** in `uuid.test.ts`, `describe('uuidv7')`:
  - `has the version-7 layout`: matches `/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/`.
  - `encodes the timestamp in the first 48 bits`: for `now = 1_733_270_400_123`, `parseInt(id.replace(/-/g, '').slice(0, 12), 16) === now`.
  - `sorts later milliseconds after earlier ones`: `uuidv7(1000) < uuidv7(1001)` and `uuidv7(1000) < uuidv7(2 ** 48 - 1)` as strings.
  - `stays valid and unique within one millisecond`: 10 000 IDs with the same `now` are all distinct and all match the layout regex.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/shared test` — expected FAIL: cannot import `uuidv7`.

- [ ] **Step 3: Implement `uuidv7` in `uuid.ts`.** 16 bytes: bytes 0–5 the 48-bit big-endian timestamp (use arithmetic, not 32-bit bitwise ops, above 2³²), the rest from `crypto.getRandomValues`, then byte 6 `= (b & 0x0f) | 0x70` and byte 8 `= (b & 0x3f) | 0x80`. No counter within a millisecond (design: nothing orders by ID). `packages/shared` has no DOM lib, so type the global locally in the module: `declare const crypto: { getRandomValues<T extends Uint8Array>(array: T): T };` with a comment that Node 24 and every browser provide it. Export from `index.ts`.

- [ ] **Step 4: Run** `pnpm --filter @coauthor/shared test` — expected PASS.

- [ ] **Step 5: Cross-check against the server.** In `packages/db-tests/src/foundation.test.ts`, inside `describe('uuidv7')`, add `it('accepts client-generated ids', …)`: import `uuidv7` from `@coauthor/shared`; `select public._is_uuidv7(${id}::uuid) as ok` is `true` for `uuidv7()`, and for `uuidv7(1_733_270_400_123)` `select (extract(epoch from uuid_extract_timestamp(${id}::uuid)) * 1000)::bigint as ms` returns `1733270400123` (`postgres` returns bigint as a string; compare as `'1733270400123'`, or `Number(...)`).
      Run: `pnpm supabase start` (Docker must be running), then `pnpm --filter @coauthor/db-tests test -- foundation` — expected PASS.

- [ ] **Step 6: Commit**
  ```bash
  git add packages/shared/src/uuid.ts packages/shared/src/uuid.test.ts packages/shared/src/index.ts packages/db-tests/src/foundation.test.ts
  git commit -m "feat(shared): generate UUIDv7 ids on the client"
  ```

### Task 2: Key conversion

**Files:**

- Create: `packages/shared/src/keys.ts`, `packages/shared/src/keys.test.ts`
- Modify: `packages/shared/src/index.ts` (add `export * from './keys';`)

**Interfaces:**

- Produces:
  - `type SnakeToCamel<S extends string>` and `type CamelToSnake<S extends string>` (string literal transforms, `allow_copies` ↔ `allowCopies`).
  - `type CamelKeys<T>` / `type SnakeKeys<T>`: `T` with every top-level key renamed, value types unchanged.
  - `toCamelKeys<T extends Record<string, unknown>>(obj: T): CamelKeys<T>` and `toSnakeKeys<T extends Record<string, unknown>>(obj: T): SnakeKeys<T>`: return a new object; top-level keys only; values (including nested objects and arrays) are the same references.

- [ ] **Step 1: Write the failing tests** in `keys.test.ts`:
  - `derives the camelCase record keys` (type-level, `expectTypeOf`): `keyof CamelKeys<DocumentRow>` equals `'id' | 'title' | 'allowCopies' | 'createdAt' | 'updatedAt' | 'contentEditedAt' | 'deletedAt' | 'deletedBy' | 'purgedAt' | 'version' | 'changeSeq'`; `keyof CamelKeys<AccessGrantRow>` includes `'resourceType' | 'resourceId' | 'principalType' | 'principalId' | 'sourceLinkId' | 'grantedBy' | 'revokedAt'`; `CamelKeys<DocumentRow>['deletedAt']` equals `Timestamp | null`; `SnakeKeys<CamelKeys<DocumentRow>>` equals `DocumentRow`.
  - `round-trips every wire row key`: for each of `DOCUMENT_ROW_KEYS`, `ACCESS_GRANT_ROW_KEYS`, `DOCUMENT_USER_STATE_ROW_KEYS`, `PROFILE_ROW_KEYS`, build an object with each key mapped to a distinct value; `toSnakeKeys(toCamelKeys(obj))` deep-equals `obj`, and no key of `toCamelKeys(obj)` contains `_`.
  - `passes unknown keys through`: `toCamelKeys({ id: 'a', future_column: 1 })` equals `{ id: 'a', futureColumn: 1 }`.
  - `leaves nested objects alone`: `toSnakeKeys({ mutationId: 'm', op: 'document.create', payload: { allowCopies: true, ownerGrantId: 'g' }, baseVersion: null })` equals `{ mutation_id: 'm', op: 'document.create', payload: { allowCopies: true, ownerGrantId: 'g' }, base_version: null }`, and its `payload` is the same reference as the input's.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/shared test` — expected FAIL: cannot import from `./keys`.

- [ ] **Step 3: Implement `keys.ts`.** Types with template literal inference (`` S extends `${infer H}_${infer T}` ``…). Runtime: `Object.fromEntries` over `Object.entries`, renaming with `/_([a-z0-9])/g` → upper, and `/[A-Z]/g` → `_` + lower. The cast from the `fromEntries` result to `CamelKeys<T>` needs one `as`, with a comment that the key transform matches the type's.

- [ ] **Step 4: Run** `pnpm --filter @coauthor/shared typecheck && pnpm --filter @coauthor/shared test` — expected PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add packages/shared/src/keys.ts packages/shared/src/keys.test.ts packages/shared/src/index.ts
  git commit -m "feat(shared): one shallow snake_case/camelCase key conversion"
  ```

### Task 3: `packages/sync` and the local database

**Files:**

- Create: `packages/sync/package.json`, `packages/sync/tsconfig.json`
- Create: `packages/sync/src/index.ts`, `packages/sync/src/records.ts`, `packages/sync/src/database.ts`, `packages/sync/src/database.test.ts`
- Modify: `pnpm-lock.yaml` (via `pnpm install`)

**Interfaces:**

- Consumes: `CamelKeys`, `DocumentRow`, `AccessGrantRow`, `DocumentUserStateRow`, `ProfileRow`, `MutationOp`, `MutationPayloads`, `RejectionReason`, `Timestamp`, `Uuid` from `@coauthor/shared`.
- Produces (all exported from `@coauthor/sync`):
  - `type SyncState = 'synced' | 'pending' | 'conflict'`
  - `type SyncFields = { syncState: SyncState; conflictReason?: RejectionReason }` — `conflictReason` is set only while `syncState` is `'conflict'`.
  - `type DocumentRecord = CamelKeys<DocumentRow> & SyncFields`; `type AccessGrantRecord = CamelKeys<AccessGrantRow> & SyncFields`; `type DocumentUserStateRecord = CamelKeys<DocumentUserStateRow> & SyncFields`; `type ProfileRecord = CamelKeys<ProfileRow>` (no sync fields: the client never writes profiles).
  - `type OutboxEntity = 'document' | 'grant' | 'userState'`
  - `type OutboxEntry` — a union over `MutationOp`: `{ mutationId: Uuid; op: Op; entity: <the op's prefix>; entityId: string; payload: MutationPayloads[Op]; baseVersion: number | null; createdAt: Timestamp; attempts: number; lastError?: string }`. `entity` is derived from the op name (`` Op extends `${infer E}.${string}` ``), so `'grant.set'` has `entity: 'grant'`. `entityId` is a string whose exact meaning per op task 1.4 decides.
  - `type SyncMeta = { key: 'cursor'; value: number } | { key: 'userId'; value: Uuid }`
  - `type AccessGrantKey = [resourceType: 'document', resourceId: Uuid, principalType: 'user', principalId: Uuid]`
  - `class LocalDatabase extends Dexie` with tables `documents: Table<DocumentRecord, Uuid>`, `accessGrants: Table<AccessGrantRecord, AccessGrantKey>`, `documentUserState: Table<DocumentUserStateRecord, [Uuid, Uuid]>`, `profiles: Table<ProfileRecord, Uuid>`, `outbox: Table<OutboxEntry, Uuid>`, `syncMeta: Table<SyncMeta, SyncMeta['key']>`.
  - `createLocalDatabase(name: string): LocalDatabase`

- [ ] **Step 1: Create the package** per the recipe in Global Constraints, then from the repo root run `pnpm --filter @coauthor/sync add dexie@4.4.7` and `pnpm --filter @coauthor/sync add -D fake-indexeddb@6.2.8`. `src/index.ts` re-exports `./records` and `./database`.

- [ ] **Step 2: Write the failing tests** in `database.test.ts`. Start with `import 'fake-indexeddb/auto';`. Each test opens `createLocalDatabase(\`test-${uuidv7()}\`)`and deletes it in`afterEach` (`db.delete()`). Build records from wire rows with `toCamelKeys`, so the tests also prove wire rows fit the tables.
  - `has the spec §5 stores`: for each table, `db.table(name).schema.primKey.name` and `schema.indexes.map(i => i.name)` equal the Global Constraints list (compound names as Dexie reports them, e.g. `'[resourceType+resourceId]'`); table names are exactly the six.
  - `has no starred or archived index`: `db.documentUserState.schema.indexes` names exclude `'starred'` and `'archived'`.
  - `round-trips each record`: a `DocumentRecord`, `AccessGrantRecord`, `DocumentUserStateRecord` (each `{ ...toCamelKeys(row), syncState: 'synced' }`) and a `ProfileRecord` read back deep-equal.
  - `keys grants by resource and principal`: putting the same grant twice with different `id`s leaves one row, carrying the second `id`; `where('[resourceType+resourceId]').equals(['document', docId])` finds it.
  - `leaves rows with a null indexed field out of that index`: a document with `deletedAt: null` and one with a timestamp; `where('deletedAt').above('').count()` is `1` and `documents.count()` is `2`.
  - `keeps a conflict reason`: a document put with `syncState: 'conflict', conflictReason: 'forbidden'` reads back with both, and `where('syncState').equals('conflict')` finds it.
  - `stores typed outbox entries`: a `'document.update'` entry is found by `where('[entity+entityId+op]').equals(['document', id, 'document.update'])`. Also a type test: an entry with `op: 'grant.set'` and `entity: 'document'` is a type error (`// @ts-expect-error`).
  - `keeps databases with different names apart`: a document put in one is not in the other.

- [ ] **Step 3: Run** `pnpm --filter @coauthor/sync test` — expected FAIL: cannot import from `./database`.

- [ ] **Step 4: Implement `records.ts` and `database.ts`** with the Interfaces above. In `LocalDatabase`, declare the tables with `declare readonly documents: Table<…>` (not `!`): with `target` ES2022, class fields are defined after `super()` and would overwrite the tables Dexie sets up. The constructor takes `name`, calls `super(name)`, then `this.version(1).stores({...})` with the Global Constraints strings verbatim. `createLocalDatabase` returns `new LocalDatabase(name)` and nothing else.

- [ ] **Step 5: Run** `pnpm --filter @coauthor/sync typecheck && pnpm --filter @coauthor/sync test` — expected PASS.

- [ ] **Step 6: Run the definition of done** from the repo root: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` (with `pnpm supabase start` running) — expected all pass, with Turbo listing `@coauthor/sync:typecheck` and `@coauthor/sync:test`.

- [ ] **Step 7: Commit**
  ```bash
  git add packages/sync pnpm-lock.yaml
  git commit -m "feat(sync): the local Dexie database and record types"
  ```
