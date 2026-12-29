# Saves From Two Servers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When two collab servers run at once, as in a deploy, neither's save drops what the other saved.

**Architecture:** `mergeAndStore` in `apps/server/src/storage.ts` replaces `storeState`. In the save's transaction it locks the document, merges the stored state into the open `Y.Doc`, and stores the result. `server.ts` calls it from the Database extension's `store`.

**Tech Stack:** TypeScript, Yjs 13.6.33, Hocuspocus 4.9.0, postgres.js, Vitest, local Supabase.

**Spec:** `docs/superpowers/specs/2026-12-29-two-server-saves-design.md`

## Global Constraints

- No dependency, migration, document schema or Electron change. No change to `apps/web`.
- The save stays one transaction, through `asCollabServer`, and writes only through `store_document_content`.
- The lock: `pg_advisory_xact_lock(hashtextextended(<document name>, 0))`, in a statement before the read.
- The save's transaction sets `idle_in_transaction_session_timeout` to 30 s, in the lock's statement.
- The merge's origin: `{ source: 'local', skipStoreHooks: true }`.
- Tests: no fixed waits; before asserting that something is absent, wait for a sign that it could have appeared.
- The tests need `pnpm supabase start`. Only one test run that uses the local Supabase at a time.

## Review Focus

- Two first saves of a document with nothing stored: no row to lock, both kept. Task 1.
- One server saves a deletion, the other still holds the deleted text: it stays deleted. Task 1.
- A document deleted forever between load and save: nothing is written back. Task 1.
- The last save of a shutdown merges something: the shutdown doesn't wait for another save. Task 2.
- Comments, whose document has its own name and lock: merged like the content. Task 2.

---

### Task 1: A save that merges

**Files:**

- Modify: `apps/server/src/storage.ts`
- Create: `apps/server/src/storage.test.ts`

**Interfaces — Produces:**

```ts
/** Merges what is stored into `document`, then stores the result, under a lock per name. */
export async function mergeAndStore(
  sql: postgres.TransactionSql,
  documentName: string,
  document: Y.Doc,
  /** Tests shorten it: how long this server may go silent before its lock is released. */
  silentLimitMs?: number, // 30_000
): Promise<void>;
```

`storeState` stays until Task 2 removes its last use.

- [ ] **Step 1: Write the failing tests**

Each test runs saves through `asCollabServer(sql, (tx) => mergeAndStore(tx, name, doc))` on a pool of its own (`postgres(serverDatabaseUrl, { max: 2, onnotice: () => {} })`, ended in `afterEach`), on a document from `seedDocument`. Each `Y.Doc` stands for one server's copy. Read the result back into a fresh doc with `fetchState`.

`it('keeps what another server saved, and brings it into the document')`: `ana` inserts `'ANA '`, `ben` inserts `'BEN '`; save `ana`, then `ben`:

```ts
expect(await storedText(name)).toBe(text(ben));
expect(text(ben)).toContain('ANA');
expect(text(ben)).toContain('BEN');
```

`it('two saves at once of a document with nothing stored are both kept')`: start `ana`'s save in a transaction that waits on a promise after `mergeAndStore` and before it commits. Start `ben`'s, in a transaction that first records its `pg_backend_pid()`. Wait until it is blocked, then let `ana`'s commit:

```ts
await vi.waitFor(async () => {
  const [row] = await adminSql<{ blocked: boolean }[]>`
    select cardinality(pg_blocking_pids(${pid})) > 0 as blocked`;
  expect(row?.blocked).toBe(true);
});
commit();
await Promise.all([first, second]);
expect(await storedText(name)).toContain('ANA');
expect(await storedText(name)).toContain('BEN');
```

Commit in a `finally`, so a failure doesn't hang.

`it('a deletion another server saved stays deleted')`: both docs start from the same state, `'keep gone'`, already saved. `ana` deletes `' gone'` and is saved; `ben`, still holding it, inserts `'BEN '` at 0 and is saved:

```ts
expect(await storedText(name)).toBe('BEN keep');
expect(text(ben)).toBe('BEN keep');
```

`it('a server that goes silent while saving loses its lock')`: `ana`'s save, with a limit of 200 ms, waits after `mergeAndStore` as above and is never let go before the assertions. `ben`'s save resolves and `'BEN '` is stored; `ana`'s rejects.

`it('writes nothing for a purged document')`: save, then `purgeDocument`, then insert and save again: `document_content` has no row for it (count through `adminSql`).

`it('ignores a name that is not a document')`: resolves for `'other'`, without a query failing.

- [ ] **Step 2: Run them to make sure they fail**

Run: `pnpm --filter @coauthor/server exec vitest run src/storage.test.ts`
Expected: FAIL, `mergeAndStore` is not exported. Then write it as `storeState(sql, documentName, Y.encodeStateAsUpdate(document))` and run again: the first three tests FAIL on the missing text or the kept deletion.

- [ ] **Step 3: Implement `mergeAndStore`**

In order: parse the name (return if it isn't one of ours); lock; `fetchState`; `Y.applyUpdate(document, stored, origin)` when there is one; encode and `store_document_content`. Lock and read are separate statements: one statement would read as of before it waited. Encode and send only after the merge, never the state Hocuspocus encoded earlier.

- [ ] **Step 4: Run the tests, then take the lock out for one run**

Run: `pnpm --filter @coauthor/server exec vitest run src/storage.test.ts`
Expected: PASS. Without the lock's statement, `two saves at once` must FAIL; with a limit of 0 (none), `a server that goes silent` must. Put it back: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/storage.ts apps/server/src/storage.test.ts
git commit -m "feat(server): a save that merges what another server stored"
```

---

### Task 2: The server saves with it

**Files:**

- Modify: `apps/server/src/server.ts` (the Database extension's `store`), `apps/server/src/storage.ts` (drop `storeState`)
- Test: `apps/server/src/server.test.ts`
- Modify: `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`, `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`

**Interfaces — Consumes:** Task 1's `mergeAndStore(sql, documentName, document)`. Hocuspocus's `store` payload carries `document`.

- [ ] **Step 1: Write the failing tests**

`it.each(['content', 'comments'] as const)("two servers keep each other's saves: %s")`: start the usual server and connect Ana (`owner`) to it; start a second one with `createCollabServer` and the same config, and connect Ben (`editor`) to its port. Once both are synced, Ana inserts `'ANA '`; wait until it is stored; destroy Ana's provider and then the first server. Ben inserts `'BEN '`:

```ts
await vi.waitFor(async () => {
  expect(await storedText(docId, kind)).toContain('BEN');
});
expect(await storedText(docId, kind)).toContain('ANA');
await vi.waitFor(() => expect(ben.doc.getText('t').toJSON()).toContain('ANA'));
```

`connect` reads the module's `url`, so give it an optional `url`. The second server is destroyed in a `finally`.

`it('a shutdown whose last save merges something does not wait for another')`: debounce 60 s; one client, synced; store another doc's state (`'ELSEWHERE '`) straight through `store_document_content` as `adminSql`; push an extension that counts `afterStoreDocument`; the client inserts `'HERE '`; wait until the server's document has it; destroy the server:

```ts
expect(await storedText(docId)).toContain('ELSEWHERE');
expect(await storedText(docId)).toContain('HERE');
expect(saves).toBe(1);
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `pnpm --filter @coauthor/server exec vitest run src/server.test.ts -t "keep each other|last save merges"`
Expected: 3 FAIL, on the missing `ANA` and `ELSEWHERE`.

- [ ] **Step 3: Implement**

`store: ({ documentName, document }) => asCollabServer(sql, (tx) => mergeAndStore(tx, documentName, document))`. Remove `storeState`.

- [ ] **Step 4: Run the server's tests, then drop the origin for one run**

Run: `pnpm --filter @coauthor/server test`
Expected: PASS. Without the merge's origin, `a shutdown whose last save merges something` must FAIL (a second save waits out the 60 s debounce). Put it back: PASS.

- [ ] **Step 5: Run the new tests 10 times**

With `{ repeats: 9 }` on them for one run of `storage.test.ts` and of the two in `server.test.ts`, one after the other; take it out again.
Expected: PASS.

- [ ] **Step 6: Correct the docs**

- Spec §7.2, "Persistence": `store` locks the document's name, merges the stored state into the open document and upserts the result, in one transaction. The rest of the bullet stays.
- Spec, "Multiple Hocuspocus instances": saves merge since 5.14, so two servers don't lose each other's edits; live editing across them still needs the Redis extension.
- Slice plan, row 5.14: `**Done <date>**` and one sentence.

- [ ] **Step 7: Run every check**

Run: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add apps/server/src docs/superpowers/specs
git commit -m "fix(server): two servers in a deploy keep each other's saves (5.14)"
```
