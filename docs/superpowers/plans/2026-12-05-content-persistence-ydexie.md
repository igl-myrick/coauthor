# Content Persistence on y-dexie Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Content persistence over `y-dexie` in `@coauthor/editor/persistence`, with the content table declared in `packages/sync`'s `LocalDatabase` so clears join metadata transactions.

**Architecture:** `packages/editor/src/persistence.ts` exports a Dexie schema fragment, the `y-dexie` addon, and functions that take the database. `attachPersistence` bridges the caller's `Y.Doc` to the doc `y-dexie` owns for that row. `LocalDatabase` spreads the fragment into its `version(1)` stores and registers the addon.

**Tech Stack:** TypeScript, `yjs`, `dexie@4.4.7`, `y-dexie@4.4.0`, `fake-indexeddb@6.2.8` (dev), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-content-persistence-design.md` (approved), `docs/adr/0005-content-persistence-on-y-dexie.md`, and the spike's probes on branch `spike/y-dexie` (`packages/editor/src/spike/ydexie-persistence.ts` and its test: a working bridge to start from).

## Global Constraints

- Branch `feat/content-persistence-ydexie`, from `main` (`d036d7c`). Never commit to `main` or touch `production`.
- Install only: in `packages/editor`, `y-dexie@4.4.0` and `dexie@4.4.7` (runtime), `fake-indexeddb@6.2.8` (dev); in `packages/sync`, `@coauthor/editor` as `workspace:*`. Pinned exactly. No `y-indexeddb`.
- `y-dexie` is imported only in `packages/editor/src/persistence.ts`.
- `packages/editor/package.json` `exports` gains `"./persistence": "./src/persistence.ts"`. `persistence.ts` imports nothing from Tiptap or the rest of `packages/editor`. `packages/sync` imports only `@coauthor/editor/persistence`.
- Schema fragment, verbatim: `CONTENT_STORES = { contents: 'key, doc: Y.Doc' }`. `y-dexie` adds its updates table, `$contents.doc_updates` (spike Q0).
- Keys: `{uuid}` and `{uuid}:comments`, lowercase hyphenated UUID; document IDs: `{uuid}`. Anything else throws before any write.
- `whenSynced` never hangs: it rejects on detach before load, on the caller's doc being destroyed, and on a load error. A caller that never awaits it sees no unhandled rejection.
- Nothing touches IndexedDB at import time.
- Named exports. No `any`.
- At the end, `pnpm typecheck && pnpm lint && pnpm test` passes (`pnpm supabase start` running) and `pnpm format:check` is clean.

## Review Focus

1. **A clear inside a metadata transaction that rolls back.** Expected: content rows **and their update rows** survive with the metadata. Task 1, test `rolls back with a surrounding transaction`; Task 2 repeats it on `LocalDatabase`.
2. **A clear from another tab while a doc is open here.** Expected: this tab's handle detaches; later edits neither throw nor recreate the row. Task 1, test `detaches when another tab clears it`.
3. **Bridge echo.** An update applied from `y-dexie`'s doc to the caller's must not be written back as a new update row. Expected: one edit adds exactly one update row. Task 1, test `writes one update row per edit`.
4. **Attach for a key whose row was just cleared** (reopening a document right after Discard). Expected: a fresh, empty doc that saves normally. Task 1, test `starts empty after a clear and saves again`.
5. **`clearPersistence` called in a transaction that omits the content tables.** Expected: it throws Dexie's scope error rather than silently running outside the transaction. Task 1, test `refuses a transaction without the content tables`.

---

### Task 1: The persistence module

**Files:**

- Create: `packages/editor/src/persistence.ts`, `packages/editor/src/persistence.test.ts`
- Modify: `packages/editor/package.json` (deps, `exports`), `pnpm-lock.yaml`

**Interfaces:**

- Produces (all from `@coauthor/editor/persistence`):
  - `CONTENT_STORES: { contents: string }` (value above); `contentAddon` (`y-dexie`'s default export).
  - `type ContentRow = { key: string }`; `type ContentDatabase = Dexie & { contents: Table<ContentRow, string> }`.
  - `contentTables(db: ContentDatabase): Table[]`: `[db.contents, db.table('$contents.doc_updates')]`.
  - `type PersistenceHandle = { whenSynced: Promise<void>; detach(): Promise<void> }`.
  - `attachPersistence(db: ContentDatabase, doc: Y.Doc, key: string): PersistenceHandle`.
  - `clearPersistence(db: ContentDatabase, documentId: string): Promise<void>`.
  - `clearAllPersistence(db: ContentDatabase): Promise<void>`.

- [ ] **Step 1: Install** from the repo root: `pnpm --filter @coauthor/editor add y-dexie@4.4.0 dexie@4.4.7` and `pnpm --filter @coauthor/editor add -D fake-indexeddb@6.2.8`; add the `exports` entry.

- [ ] **Step 2: Write the failing tests** in `persistence.test.ts` (`import 'fake-indexeddb/auto'`). The test database is a `Dexie` subclass with `addons: [contentAddon]` and `version(1).stores({ ...CONTENT_STORES, meta: 'id' })`, a fresh name per test, deleted in `afterEach`. "Another tab" is a second instance with the same name. Allow `y-dexie`'s live queries to settle with a short `wait()` (the spike used 50–300 ms) where noted.
  - Carried from the first 1.2 build: `restores content in a later doc`; `keeps content and comments apart`; `rejects keys that are not a document's` (`'not-a-uuid'`, uppercase, `` `${id}:content` ``, `''`; no `contents` row written); `detach is idempotent`; `clears both of a document's rows`; `clears a document that was never stored`; `stops saving a doc that was attached when it is cleared` (after the clear and an edit, no `contents` row for `id`); `settles whenSynced when detached before it loads` (rejects, `/detached/`); `detaches when its doc is destroyed` (rejects, `/detached/`).
  - `detaches when another tab clears it`: attach in tab A; `clearPersistence(tabB, id)`; wait; editing A's doc does not throw, and no row for `id` reappears.
  - `writes one update row per edit`: after `whenSynced`, one `insert` on the caller's doc; wait; the updates table holds exactly one more row for `id`.
  - `starts empty after a clear and saves again`: write, detach, clear, attach a new doc to `id`: empty; write `'again'`, detach, attach another: `'again'`.
  - `commits with a surrounding transaction`: seed a `meta` row and content; in `db.transaction('rw', [db.meta, ...contentTables(db)], …)` delete the meta row and `clearPersistence`; after commit, the meta row, both `contents` rows and every update row for `id` are gone.
  - `rolls back with a surrounding transaction`: the same, but throw at the end; afterwards the meta row, the `contents` row and the update rows are all still there (counts equal to before).
  - `refuses a transaction without the content tables`: inside `db.transaction('rw', db.meta, …)`, `clearPersistence(db, id)` rejects.
  - `clears every document's content and nothing else`: two documents and a `meta` row; `clearAllPersistence(db)`; `contents` and the updates table are empty, `meta` still has its row.
  - `rejects a key in place of a document ID`: `clearPersistence(db, \`${id}:comments\`)` rejects.

- [ ] **Step 3: Run** `pnpm --filter @coauthor/editor test -- persistence`: expected FAIL, cannot import `./persistence`.

- [ ] **Step 4: Implement `persistence.ts`.** Start from the spike's bridge. Required behavior beyond it:
  - Row first: `db.contents.get(key)` then `add({ key })` if missing, in one `rw` transaction on `contentTables(db)` so two attaches can't race to add.
  - `whenSynced` is a promise the handle rejects on detach (`new Error('Persistence was detached before it loaded')`); it also rejects with `y-dexie`'s load error. Attach a no-op `catch` to it.
  - Bridge tags its own applications with a module-private origin so neither side re-applies or re-stores them (Review Focus 3).
  - Detach on `y-dexie`'s doc `destroy` (row deleted anywhere) and on the caller's doc `destroy`; `detach` unhooks both listeners and calls `DexieYProvider.release` once.
  - `clearPersistence` / `clearAllPersistence` use `db.contents.bulkDelete` / `db.contents.clear()`; `y-dexie` deletes update rows in the same transaction (spike Q3b). If `clear()` leaves update rows behind (`y-dexie` may only hook row deletes), also clear the updates table and note it in the ledger.

- [ ] **Step 5: Run** `pnpm --filter @coauthor/editor typecheck && pnpm --filter @coauthor/editor test`: expected PASS, the 120 existing editor tests included.

- [ ] **Step 6: Commit**
  ```bash
  git add packages/editor pnpm-lock.yaml
  git commit -m "feat(editor): persist document content with y-dexie, clearable in a transaction"
  ```

### Task 2: Content in `LocalDatabase`

**Files:**

- Modify: `packages/sync/package.json`, `packages/sync/src/database.ts`, `packages/sync/src/database.test.ts`, `pnpm-lock.yaml`

**Interfaces:**

- Consumes: Task 1's `CONTENT_STORES`, `contentAddon`, `contentTables`, `clearPersistence`, `attachPersistence`, `ContentRow`.
- Produces: `LocalDatabase` with `declare readonly contents: Table<ContentRow, string>`, so it satisfies `ContentDatabase`. Tasks 1.4 and 1.5 pass it to the persistence functions.

- [ ] **Step 1: Add the dependency:** `"@coauthor/editor": "workspace:*"` in `packages/sync`'s `dependencies`, then `pnpm install`.

- [ ] **Step 2: Write the failing tests** in `database.test.ts`:
  - Update `has the spec §5 stores`: the table list also has `contents` (primary key `key`) and `$contents.doc_updates`.
  - `clears content and metadata together`: put a `DocumentRecord`, attach content for its ID and write; in `db.transaction('rw', [db.documents, ...contentTables(db)], …)` delete the document and `clearPersistence(db, id)`; both gone. Then the same with a thrown error: both still there.
  - Type test: `expectTypeOf<LocalDatabase>().toExtend<ContentDatabase>()`.

- [ ] **Step 3: Run** `pnpm --filter @coauthor/sync test`: expected FAIL (no `contents` table).

- [ ] **Step 4: Implement:** `super(name, { addons: [contentAddon] })`, spread `...CONTENT_STORES` into `version(1).stores`, declare the `contents` table. Update the comment above `stores` to say content lives here (ADR 0005).

- [ ] **Step 5: Run** `pnpm --filter @coauthor/sync typecheck && pnpm --filter @coauthor/sync test`: expected PASS.

- [ ] **Step 6: Definition of done** from the repo root: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`, all pass.

- [ ] **Step 7: Commit**
  ```bash
  git add packages/sync pnpm-lock.yaml
  git commit -m "feat(sync): keep document content in the local database"
  ```
