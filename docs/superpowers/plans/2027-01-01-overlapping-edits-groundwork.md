# Overlapping Offline Edits, Groundwork (5.9a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every document records whose each editing session is, and a device that stops being in step with the server keeps a copy of the content from just before. Nothing visible changes.

**Architecture:** A `Y.Map` in the content doc maps each session's Yjs client ID to a user ID, written after that session's first own edit. A "base keeper" per open document watches the doc and its connection, and saves the base to a new local table through the `packages/editor` persistence interface. 5.9b will read both; this branch only writes them.

**Tech Stack:** TypeScript, Yjs, Dexie/`y-dexie`, Hocuspocus provider, Vitest. No new dependency.

**Spec:** [`docs/superpowers/specs/2027-01-01-overlapping-edits-design.md`](../specs/2027-01-01-overlapping-edits-design.md), §2 and §5. §1, §3, §4 and §6 are 5.9b, which gets its own plan once this is merged.

## Global Constraints

- One new Dexie version, `version(5)`, adding only `contentBases: 'key'`. Never edit versions 1 to 4. No Postgres migration.
- No node, mark or attribute change; `CONTENT_SCHEMA_VERSION` stays 2.
- Opening a document without editing writes nothing, to the doc or to `contentBases`.
- The session record is a hint. Nothing may use it to decide permissions.
- A failed base write never affects editing, saving or syncing: one `warnUnlessClosing`, and edits merge as today.
- Only `packages/editor/src/persistence.ts` touches `contentBases`.
- Bases are for the content only, never the comments.
- Tests wait for a result, never a length of time.
- Branch: `feat/overlapping-edits`. Only one run at a time may use local Supabase (live, database, server and browser tests).

## Review Focus

1. **Someone types while an app start is still connecting.** The base is the content from before the first letter, not after it (Task 3).
2. **A base from an earlier offline stretch is still there after days of working online.** It must be gone once in step, or it would later make shared edits look like overlaps (Task 3).
3. **Two tabs of one document go offline and both are edited.** The first tab's base stays; the second's already has the first one's edits (Tasks 2 and 3).
4. **The document is removed, or the user signs out, while a base is being saved.** Nothing of it is left on the device (Task 2).
5. **Someone else's device, or a modified app, puts junk in the session map.** Reading it skips the junk and never throws (Task 1).

---

### Task 1: Record whose session it is

**Files:**

- Create: `packages/editor/src/session-users.ts`
- Modify: `packages/editor/src/index.ts` (export both functions)
- Test: `packages/editor/src/session-users.test.ts` (`// @vitest-environment jsdom`, as in `text-recording.test.ts`)

**Interfaces:**

- Produces:
  - `recordSessionUser(doc: Y.Doc, userId: Uuid): () => void`: starts watching; returns the stop function.
  - `readSessionUsers(doc: Y.Doc): Map<number, Uuid>`: Yjs client ID to user ID.
  - The map's name in the doc is `sessionUsers`; keys are `String(clientID)`, values the user's ID.

- [ ] **Step 1: Write the failing tests.** Each uses a `Y.Doc` with an editor from `editorExtensions(doc)` unless it says otherwise; `ANA` and `BEN` are UUIDs.

```ts
test('the first edit records whose session it is', () => {
  // recordSessionUser(doc, ANA); type 'a'
  expect(readSessionUsers(doc)).toEqual(new Map([[doc.clientID, ANA]]));
});
test('opening a document writes nothing', () => {
  // content from another doc applied, then recordSessionUser and an editor, no edit
  expect(Y.encodeStateVector(doc)).toEqual(before);
});
test("someone else's edit records nothing", () => {
  // apply BEN's update with an origin
  expect(readSessionUsers(doc).has(doc.clientID)).toBe(false);
});
test('later edits write no more', () => {
  // type twice; count updates that touch the map
  expect(mapChanges).toBe(1);
});
test('a session that gets a new client ID is recorded again', () => {
  // type; doc.clientID = other number; type
  expect(readSessionUsers(doc)).toEqual(
    new Map([
      [first, ANA],
      [second, ANA],
    ]),
  );
});
test('undo takes the text away, not the record', () => {
  // type; editor.commands.undo()
  expect(editor.getText()).toBe('');
  expect(readSessionUsers(doc).get(doc.clientID)).toBe(ANA);
});
test('two devices agree, whichever update comes first', () => {
  // ANA and BEN edit apart; exchange in both orders
  expect(readSessionUsers(one)).toEqual(readSessionUsers(two));
  expect(readSessionUsers(one).size).toBe(2);
});
test('junk is skipped', () => {
  // the map given: 'x' -> ANA, '-1' -> ANA, '1.5' -> ANA, '7' -> 'not-a-uuid', '8' -> 5, '9' -> new Y.Map(), '10' -> ANA
  expect(readSessionUsers(doc)).toEqual(new Map([[10, ANA]]));
});
test('a copy leaves it out', () => {
  expect(readSessionUsers(rebuildContent(doc)).size).toBe(0);
});
test('nothing is recorded after stopping', () => {
  // stop(); type
  expect(readSessionUsers(doc).size).toBe(0);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --filter @coauthor/editor exec vitest run src/session-users.test.ts`
Expected: FAIL, the module doesn't exist.

- [ ] **Step 3: Implement.** Listen to `afterTransaction`. An own edit is a transaction with `local` true in which this client's clock grew (`afterState` over `beforeState` for `doc.clientID`). Unless the map already has this client ID, set it in a `doc.transact` of its own, with a module-level symbol as origin, as `recordMoves` does, so undo leaves it alone. An edit that only deletes doesn't grow the clock and records nothing: the spec accepts that such changes have no name. In the file's header comment, say it is a hint that anyone with edit access can write falsely.

- [ ] **Step 4: Run the package's tests**

Run: `pnpm --filter @coauthor/editor test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/editor/src/session-users.ts packages/editor/src/session-users.test.ts packages/editor/src/index.ts
git commit -m "feat(editor): a document records whose each editing session is (5.9a)"
```

---

### Task 2: A place for the base

**Files:**

- Modify: `packages/editor/src/persistence.ts`
- Modify: `packages/sync/src/database.ts` (`version(5)`, the table's `declare`)
- Test: `packages/editor/src/persistence.test.ts` (new `describe('the base')`; add `...CONTENT_BASE_STORES` and the table to `TestDatabase`)
- Test: `packages/sync/src/database.test.ts`, `packages/sync/src/removal.test.ts`, `packages/sync/src/session.test.ts`

**Interfaces:**

- Produces, from `@coauthor/editor/persistence`:
  - `CONTENT_BASE_STORES = { contentBases: 'key' }`
  - `type ContentBaseRow = { key: string; state: Uint8Array }`: `state` is a V1 update (`Y.encodeStateAsUpdate`).
  - `saveBase(db: ContentDatabase, key: string, state: Uint8Array, replacement: number): Promise<void>`: writes nothing if `key` has a base already, if its content row is gone, or if the content was replaced since `replacement`.
  - `removeBase(db: ContentDatabase, key: string): Promise<void>`
  - `ContentDatabase` gains `contentBases: Table<ContentBaseRow, string>`, and `contentTables(db)` includes it.

- [ ] **Step 1: Write the failing tests in `persistence.test.ts`**

```ts
describe('the base', () => {
  it('is kept as it was given', async () => {
    // write(id, 'hello'); saveBase(db, id, state, 0)
    expect((await db.contentBases.get(id))?.state).toEqual(state);
  });
  it('keeps the first one', async () => {
    // saveBase with first, then with second
    expect((await db.contentBases.get(id))?.state).toEqual(first);
  });
  it('can be saved again once removed', async () => {
    expect((await db.contentBases.get(id))?.state).toEqual(second);
  });
  it('is not saved for content that is gone', async () => {
    // clearPersistence(db, id), then saveBase
    expect(await db.contentBases.count()).toBe(0);
  });
  it('is not saved for content that was replaced since', async () => {
    // replaceContent(db, id, doc), then saveBase(db, id, state, 0)
    expect(await db.contentBases.count()).toBe(0);
  });
  it('goes when the content is replaced', async () => {
    expect(await db.contentBases.count()).toBe(0);
  });
  it('goes with its document, and no other', async () => {
    // bases for id and other; clearPersistence(db, id)
    expect(await db.contentBases.toCollection().primaryKeys()).toEqual([other]);
  });
  it('comes back when the transaction that cleared it fails', async () => {
    // clearPersistence inside a transaction that then throws
    expect(await db.contentBases.count()).toBe(1);
  });
  it('goes with everything on sign-out', async () => {
    // clearAllPersistence(db)
    expect(await db.contentBases.count()).toBe(0);
  });
});
```

- [ ] **Step 2: Write the failing tests in `packages/sync`**

- `database.test.ts`: add `'contentBases'` to the store list and `expect(schemaOf('contentBases')).toEqual(['key'])`. Add `'a version 4 database keeps its content, upload records and refused edits'`, built like the version 3 test with `old.version(4).stores({ refusedEdits: 'id, documentId' })` and one refused edit; expect all of it unchanged and `contentBases.count()` to be 0.
- `removal.test.ts`: `'removing a document deletes its base'`, built like `'removing a document deletes its refused edits'`.
- `session.test.ts`: in the existing test that checks what signing out clears, seed a base and expect `contentBases.count()` to be 0.

- [ ] **Step 3: Run them to see them fail**

Run: `pnpm --filter @coauthor/editor exec vitest run src/persistence.test.ts -t "the base"` and `pnpm --filter @coauthor/sync exec vitest run src/database.test.ts src/removal.test.ts src/session.test.ts`
Expected: the new tests FAIL (`contentBases` undefined); the others pass.

- [ ] **Step 4: Implement.** `saveBase` checks and writes in one `inContentTransaction`. `replaceContent`, `clearPersistence` and `clearAllPersistence` delete bases beside `contentUploads`. In `database.ts`, add after version 4, with a comment that no upgrade is needed because a document without a base merges as before:

```ts
this.version(5).stores({ ...CONTENT_BASE_STORES });
```

- [ ] **Step 5: Run both packages' tests and the type check**

Run: `pnpm --filter @coauthor/editor test`, `pnpm --filter @coauthor/sync test` and `pnpm typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/editor/src/persistence.ts packages/editor/src/persistence.test.ts packages/sync/src
git commit -m "feat(editor, sync): a local table for content from before a device went offline (5.9a)"
```

---

### Task 3: Keep the base of every open document

**Files:**

- Create: `apps/web/src/content/base-keeper.ts`
- Modify: `apps/web/src/content/content-manager.ts` (`openEntry`, `closeEntry`)
- Test: `apps/web/src/content/base-keeper.test.ts`
- Test: `apps/web/src/content/content-manager.live.test.ts`

**Interfaces:**

- Consumes: `recordSessionUser` (Task 1); `saveBase`, `removeBase` (Task 2); `ContentConnection.getState()`, `.serverHasAll()` and `.subscribe()`; `ContentSession.replacement`.
- Produces:

```ts
export type BaseKeeper = {
  /** The connection's state may have changed. */
  check(): void;
  stop(): void;
};
export function createBaseKeeper(options: {
  doc: Y.Doc;
  /** `unknown`: the server doesn't have the document yet, so there is nothing to compare with. */
  standing: () => 'in-step' | 'apart' | 'unknown';
  serverHasAll: () => boolean;
  save: (state: Uint8Array) => Promise<void>;
  remove: () => Promise<void>;
}): BaseKeeper;
```

- [ ] **Step 1: Write the failing unit tests.** `save` and `remove` are spies; `saved()` is the text of the last state saved; `standing` and `serverHasAll` return variables the test sets, followed by `check()`.

```ts
test('the first edit made apart saves the content from before it', () => {
  // doc 'hello', apart; insert ' world'
  expect(saved()).toBe('hello');
});
test('a first edit that deletes still saves what it deleted', () => {
  // doc 'hello', apart; delete everything
  expect(saved()).toBe('hello');
});
test('an edit that sets off another saves the content from before both', () => {
  // an afterTransaction listener, added before the keeper, that inserts again once
  expect(saved()).toBe('hello');
});
test('only the first edit saves', () => {
  expect(save).toHaveBeenCalledTimes(1); // three edits
});
test('nothing is saved in step, or while the server has no such document', () => {
  // test.each: 'in-step', 'unknown'
  expect(save).not.toHaveBeenCalled();
});
test("someone else's change saves nothing, and is in the base of a later edit", () => {
  // apart; apply a remote update ' remote'; then insert
  expect(save).toHaveBeenCalledTimes(1);
  expect(saved()).toContain('remote');
});
test('a transaction that changes nothing saves nothing', () => {
  // apart; doc.transact(() => {}); then a remote update; then insert
  expect(saved()).toContain('remote');
});
test('a drop with edits on their way saves at once', () => {
  // in step, serverHasAll false; then apart
  expect(saved()).toBe('hello');
});
test('a drop with nothing on its way waits for an edit', () => {
  // in step, serverHasAll true; then apart
  expect(save).not.toHaveBeenCalled();
});
test('getting in step removes it, and the next stretch saves a new one', () => {
  // apart, edit; in step; edit; apart; edit
  expect(remove).toHaveBeenCalledTimes(1);
  expect(saved()).toBe(contentBeforeTheLastEdit);
});
test('a remove never overtakes a save still under way', async () => {
  // save returns a promise the test holds; get in step; release it
  expect(order).toEqual(['saved', 'removed']);
});
test('a failed save or remove is logged once and the next one still runs', async () => {
  expect(warnUnlessClosing).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalled();
});
test('nothing is saved after stop', () => {
  expect(save).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --filter @coauthor/web exec vitest run --project unit src/content/base-keeper.test.ts`
Expected: FAIL, the module doesn't exist.

- [ ] **Step 3: Implement the keeper.** Yjs discards deleted text as a transaction ends, so the copy is made before it starts, and a follow-up transaction begins before the first one's `update` is told:

```ts
// beforeTransaction(transaction):
if (transaction.local && standing() === 'apart' && !kept) before ??= Y.encodeStateAsUpdate(doc);
// update(_update, _origin, _doc, transaction):
if (transaction.local && before !== null) keep(before); // kept = true, before = null, queue save
// afterAllTransactions:
before = null;
```

`check()` compares `standing()` with the last one it saw. Becoming `in-step`: `kept = false` and queue a remove, whether or not this tab saved one, as an earlier session may have. Going from `in-step` to anything else with `serverHasAll()` false: keep the content now. Saves and removes run one after another on one promise chain; each failure goes to `warnUnlessClosing('Keeping the content from before going offline failed', error)`.

- [ ] **Step 4: Run them to see them pass**

Run: the command from Step 2. Expected: PASS.

- [ ] **Step 5: Write the failing live tests.** A helper `baseText(db, documentId)` reads `db.contentBases` into a doc and gives its text, or `null`. Use `startServer`, `managerFor`, `openLive`, `until` and a `db` the test keeps.

```ts
test('a document edited offline keeps its content from before', async () => {
  // openLive with 'hello' on the server; server.stop(); wait for 'offline'; insert
  await vi.waitFor(async () => expect(await baseText(db, documentId)).toBe('hello'));
});
test('typing before the first connection keeps the content from before the first letter', async () => {
  // 'hello' stored by an earlier manager on the same db; server.holdAdmission(`doc:${documentId}`);
  // acquire, setOnServer, resume, wait for loaded; insert
  await vi.waitFor(async () => expect(await baseText(db, documentId)).toBe('hello'));
});
test('a base left from before is gone once in step', async () => {
  // saveBase straight to the db, then openLive
  await vi.waitFor(async () => expect(await baseText(db, documentId)).toBeNull());
});
test('a background upload removes it', async () => {
  // edited offline and closed; a new server on the same port; uploadInBackground
  await vi.waitFor(async () => expect(await baseText(db, documentId)).toBeNull());
});
test('a second tab keeps the first one’s', async () => {
  // two managers on two LocalDatabase instances of one name, both offline; edit in one,
  // wait for the text in the other, edit there and wait for that edit in the first
  expect(await baseText(db, documentId)).toBe('hello');
});
test('a document the server does not have yet keeps none', async () => {
  // acquire without setOnServer; insert; wait until waitingContent(db) has it
  expect(await baseText(db, documentId)).toBeNull();
});
test('an edit through the manager records whose session it is', async () => {
  // owner and other edit one document
  await vi.waitFor(() =>
    expect([...readSessionUsers(a.session.doc).values()].sort()).toEqual(
      [owner.id, other.id].sort(),
    ),
  );
});
```

- [ ] **Step 6: Run them to see them fail**

Run: `pnpm --filter @coauthor/web exec vitest run --project live src/content/content-manager.live.test.ts -t "base|content from before|first letter|keeps the first|keeps none|whose session|removes it"`
Expected: FAIL.

- [ ] **Step 7: Wire it up in `openEntry`.** Call `recordSessionUser(session.doc, owner)`. Create the keeper once the content session has loaded, if the entry isn't closed. `standing`: `'unknown'` while `entry.onServer` is false; `'in-step'` when the content connection is `connected` and `synced`; else `'apart'`. `save` passes `session.replacement`. Call `check()` first in the content connection's `subscribe` callback, before anything there can close the entry, and once when the keeper is created. `closeEntry` stops both before it closes the connection, which must not look like a drop.

- [ ] **Step 8: Run the package's tests**

Run: `pnpm --filter @coauthor/web test`
Expected: PASS. If an old test counts updates or compares whole docs and now sees the session record, change what it counts, and name it in the commit message.

- [ ] **Step 9: Check that typing is no slower.** Run the typing guard: `pnpm --filter @coauthor/web exec playwright test comments-typing --project=chromium`. Expected: PASS. Then, in a throwaway script, time `Y.encodeStateAsUpdate` on a 1,500-paragraph doc with 200 threads' worth of edits, 20 times, and put the median in the commit message. Above 16 ms, stop and report: the first letter typed offline would be felt.

- [ ] **Step 10: Commit**

```bash
git add apps/web/src/content
git commit -m "feat(web): open documents keep their content from before going offline (5.9a)"
```

---

### Task 4: Documents and the full check

**Files:**

- Modify: `CLAUDE.md` (content persistence interface)
- Modify: `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` (§5, §7)
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (5.9's row)

- [ ] **Step 1: `CLAUDE.md`.** In the list of persistence functions, after `settleReceived`, add: `` `saveBase(db, key, state, replacement)` and `removeBase(db, key)` for the content from before this device went offline ``.

- [ ] **Step 2: The spec.** §5, after `version(4)`: `` `version(5)` adds `contentBases: 'key'`, local only: a document's content from when this device was last in step with the server, kept while edits wait, to find edits that overlap (maintainer, 2027-01-01; `docs/superpowers/specs/2027-01-01-overlapping-edits-design.md`). `` §7: the content doc's `sessionUsers` map, what it holds, and that it is a hint and never used for permissions.

- [ ] **Step 3: The slice plan.** Split 5.9's row into **5.9a** (done, with the date and both document links) and **5.9b** (finding, fixing and showing), and replace "Edits still merge as they do now" with the maintainer's 2027-01-01 decision: overlapping sentences are put back to the shared wording before sending, and the person's own are kept for them to choose.

- [ ] **Step 4: Run everything**

Run: `pnpm format:check && pnpm typecheck && pnpm lint && pnpm test`, then the browser tests that cover offline work: `pnpm --filter @coauthor/web exec playwright test offline sync-status sign-out`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add CLAUDE.md docs
git commit -m "docs: the base and session users, and 5.9 in two parts (5.9a)"
```

## Maintainer actions

None: no migration to push. Releasing this shuts out tabs still running an older version, as every Dexie version does; they show "coauthor has been updated" with Reload.
