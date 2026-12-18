# Compact Text Moves Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store the record of where text moved (ADR 0006) in a compact, per-session, dated form, so documents grow about half as much, with no change to how comments are placed.

**Architecture:** The record moves from a `Y.Array` of five-number arrays (`textMoves`) to a `Y.Map` named `textMoveSessions`. It holds one `Y.Array<Uint8Array>` per editing session, keyed by that session's Yjs client ID, with one encoded chunk per recorded edit. Each chunk carries a format byte, the day it was written and its moves, delta-encoded as variable-length integers. `TextMoves` decodes the chunks into the same links it builds today, so `follow`, `comment-anchors` and `comment-tracking` don't change. The per-session dates are there so that old sessions can later be cleaned up without another format change; this plan doesn't build that cleanup.

**Tech Stack:** TypeScript, Yjs 13.6.33, Vitest. No new dependency: `lib0` isn't a direct dependency of `packages/editor`, so the integer encoding is written by hand.

**Spec:** `docs/adr/0006-recording-where-text-moves.md` (amended in Task 4), and "Where a highlight is" in `docs/superpowers/specs/2026-12-16-comments-design.md`.

## Background and decisions

Measured 2026-12-17 in Chromium, with throwaway code, after reloading each document. With 100 comments:

| Document                         | Without records | Records now | Compact (this plan) |
| -------------------------------- | --------------: | ----------: | ------------------: |
| 10,000 edits over 40 sessions    |          102 KB |      317 KB |              200 KB |
| 40,000 edits over 160 sessions   |          260 KB |    1,196 KB |              678 KB |
| 600 paragraphs restyled 40 times |          516 KB |    1,084 KB |              611 KB |

Typing stayed at about 1 to 3 ms a keystroke and Enter at 2 to 7 ms in all of them. The cost is size, not speed.

- **No version bump.** `CONTENT_SCHEMA_VERSION` stays 2. `production` still has version 1, so no released app has ever written or read `textMoves`. This plan must land before version 2 is released. After that, a format change would need another version bump.
- **A new field name, not a new type under the old one.** A Yjs doc can't hold `textMoves` as both an array and a map. Local development documents with an old `textMoves` array are ignored: that array is never read. Comments aren't on screen yet, so nobody can see a difference.
- **Nothing is removed.** "Records are only ever added" still holds. Cleaning up old sessions (merging their chunks, dropping records whose text is completely gone) is deferred. In throwaway tests it was safe only once every device had synced, and it lost 7 of 893 comments when done straight away. It would need its own decision.
- **Keyed by client ID.** Each editing session has its own Yjs client ID, so concurrent sessions never write to the same key. A session creates its own entry only if it's missing, and never replaces one.
- **The writer's clock dates each chunk.** The day isn't trusted, and placing comments never reads it. Only the later cleanup would.

## Global Constraints

- No new or changed dependencies. No migration. No Tiptap schema change. `CONTENT_SCHEMA_VERSION` stays `2`.
- Placement results must not change. Every existing test in `apps/web/src/editor/comment-*.test.ts` and `text-recording.test.ts` passes, with only the record's reading and writing in test helpers updated.
- Reading trusts nothing. Any value in `textMoveSessions` (a wrong type, truncated or oversized bytes, an unknown format byte) is skipped, never thrown.
- Only `text-moves.ts` and `text-move-codec.ts` know the storage format.
- Branch `feat/compact-text-moves`, from `origin/main`. Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A chunk from a hostile client whose varints never end, or overflow past `Number.MAX_SAFE_INTEGER`, must be skipped whole, not partly read. (Task 1)
2. Two devices recording at once, then syncing, must both keep every chunk, in both orders of arrival. (Task 2)
3. Deleting or replacing a session's entry, which no app does today but a hostile client can, must make readers reread everything, so the links never hold records that are gone. (Task 2)
4. Undo must never take a record back: writes keep their own transaction origin, which the undo manager doesn't track. (Task 2)
5. A document that still has an old `textMoves` array must open, record into the new field, and place threads from the new field only. (Task 2)

---

### Task 1: The chunk codec

**Files:**

- Create: `packages/editor/src/text-move-codec.ts`
- Test: `packages/editor/src/text-move-codec.test.ts`

**Interfaces:**

- Consumes: `Move` from `text-moves.ts` (type-only import).
- Produces: `encodeChunk(moves: readonly Move[], day: number): Uint8Array`, `decodeChunk(bytes: Uint8Array): { day: number; moves: Move[] } | null`, `CHUNK_FORMAT = 1`, `dayOf(time: number): number` (whole days since 1970-01-01 UTC).

Format, in order, each number an unsigned LEB128 varint of at most 8 bytes:

1. the format byte `1`,
2. `day`,
3. the number of distinct clients, then each client ID, in order of first appearance (from, then to, move by move),
4. then for each move: `fromIndex * clientCount + toIndex`, then the zigzag of `fromClock` minus the previous move's `fromClock + length` (0 for the first), the same for `toClock`, then `length`.

The decoder reads moves until the bytes end. It returns `null` if any of these hold: the format byte isn't `1`; a varint runs past the end or is longer than 8 bytes; a value or a decoded clock isn't a safe non-negative integer; a client index is out of range; the client count is 0 while moves follow; there are no moves; or any decoded move fails `isMove`. Zigzag uses arithmetic, not bit operations, so values above 2^31 work. `encodeChunk` throws if a clock or length is 2^50 or more. Yjs clocks count letters, so no real document gets near that.

- [ ] **Step 1: Write the failing tests**

```ts
describe('chunks', () => {
  it('reads back what it wrote', () => {
    const moves: Move[] = [
      [3_000_000_000, 5, 7, 0, 2],
      [3_000_000_000, 40, 7, 2, 9],
      [12, 1, 7, 11, 1],
    ];
    expect(decodeChunk(encodeChunk(moves, 20_804))).toEqual({ day: 20_804, moves });
  });
  it('writes a restyled paragraph run in under 6 bytes a move', () => {
    const moves: Move[] = Array.from({ length: 600 }, (_, i) => [1, i * 102, 2, i * 100, 98]);
    expect(encodeChunk(moves, 1).length).toBeLessThan(600 * 6);
  });
  it.each([
    ['an unknown format', [2, 1, 1, 1, 0, 0, 0, 1]],
    ['a varint that never ends', [1, 1, 1, 1, 0, 0, 0, 0x80]],
    ['a client index out of range', [1, 1, 1, 1, 5, 0, 0, 1]],
    ['no moves', [1, 1, 1, 1]],
    ['a move onto its own letters', [1, 1, 1, 1, 0, 0, 2, 3]],
  ])('skips %s', (_, bytes) => expect(decodeChunk(Uint8Array.from(bytes))).toBeNull());
  it('skips a value past the largest safe integer', () => {
    const big = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f];
    expect(decodeChunk(Uint8Array.from([1, 1, 1, ...big, 0, 0, 0, 1]))).toBeNull();
  });
  it('refuses to write a clock it cannot read back', () => {
    expect(() => encodeChunk([[1, 2 ** 50, 2, 0, 1]], 1)).toThrow();
  });
  it('counts days in UTC', () => expect(dayOf(Date.UTC(2026, 11, 17, 23, 59))).toBe(20_804));
});
```

- [ ] **Step 2: Run them, expecting failure**

Run: `pnpm --filter @coauthor/editor exec vitest run src/text-move-codec`
Expected: FAIL, cannot find module `./text-move-codec`.

- [ ] **Step 3: Implement the codec** as specified above.

- [ ] **Step 4: Run them, expecting a pass**

Same command. Expected: all pass.

- [ ] **Step 5: Commit** `feat(editor): encode text move records compactly`

### Task 2: Record into per-session chunks

**Files:**

- Modify: `packages/editor/src/text-moves.ts` (`TEXT_MOVES_FIELD`, `recordMoves`, `movesIn`, `TextMoves` constructor, `onChange`, `read`, `destroy`)
- Modify: `packages/editor/src/text-moves.test.ts` (helper `docWith`, the deletion test at about line 83, new tests)
- Modify: `apps/web/src/editor/text-recording.test.ts:29` (helper `moves`)

**Interfaces:**

- Consumes: Task 1's `encodeChunk`, `decodeChunk`, `dayOf`.
- Produces: `TEXT_MOVES_FIELD = 'textMoveSessions'`; `recordMoves(doc: Y.Doc, moves: readonly Move[], time = Date.now()): void`; `readMoves(doc: Y.Doc): Move[]` (every valid move in the record, for tests and later tools; order: sessions by key, then chunks in order). `TextMoves`'s public API (`version`, `follow`, `newBudget`, `destroy`) is unchanged.

Behaviour:

- `recordMoves` returns early for no moves. Otherwise, in one transaction with origin `TEXT_MOVES`, it gets or creates the `Y.Array` at key `String(doc.clientID)` and pushes `encodeChunk(moves, dayOf(time))`.
- `TextMoves` uses `observeDeep` on the map. If an event inserts into a session's array, it reads only the inserted chunks. Any other change (a key added with a non-empty array, a key deleted or replaced, a chunk deleted) clears the links and rereads everything. `version` goes up on every event, as now.
- When reading, a value that isn't a `Y.Array`, an element that isn't a `Uint8Array`, or a chunk that `decodeChunk` rejects is skipped.

- [ ] **Step 1: Update the helpers and write the failing tests.** `docWith(...moves)` writes `encodeChunk` chunks straight into a session array (one chunk per argument group), so the hostile-move tests keep going through `isMove`. Tests that need invalid five-number moves call a new `docWithChunks(...chunks: Uint8Array[])`. `text-recording.test.ts`'s `moves(on)` becomes `readMoves(on.content)`. New tests in `text-moves.test.ts`:
  - `records each session under its own client ID, dated`: two docs with client IDs 1 and 2 each call `recordMoves(..., Date.UTC(2026, 11, 17))`, then sync both ways. Expect the map's keys to be `['1', '2']`, each array to hold one chunk that decodes with `day` 20,804, and `readMoves` to be the same on both docs.
  - `keeps every chunk when two devices record at once`: both record twice without syncing, then sync in both orders. Expect 4 moves on each, and `follow` to give the same result on each.
  - `skips what it can't read`: a session value that's a `Y.Map`, an array holding a string and a truncated chunk, and one valid chunk. Expect only the valid chunk's links to be followed.
  - `rereads everything when a session is taken away`: record, follow, delete the map key, then expect `follow` to reach only the starting letters and `version` to have gone up.
  - `ignores an old textMoves array`: a doc with `getArray('textMoves').push([[1, 0, 2, 0, 1]])`. Expect `follow` from letter 1:0 to reach only 1:0.
  - `undo never takes back a record`: a `Y.UndoManager` on the content fragment, `recordMoves`, then `undo()`. Expect `readMoves` unchanged.

- [ ] **Step 2: Run them, expecting failure**

Run: `pnpm --filter @coauthor/editor exec vitest run src/text-moves`
Expected: the new tests fail (`readMoves` isn't exported; records land in `textMoves`).

- [ ] **Step 3: Implement the storage change** in `text-moves.ts` as described.

- [ ] **Step 4: Run the editor and web tests**

Run: `pnpm --filter @coauthor/editor test && pnpm --filter @coauthor/web exec vitest run --project unit src/editor`
Expected: all pass, including `comment-random.test.ts` with 0 lost.

- [ ] **Step 5: Commit** `feat(editor): store text moves compactly, by session and day`

### Task 3: Check it end to end

**Files:** none changed, unless a check fails.

- [ ] **Step 1: Run every check.** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`, then `pnpm test:e2e`. Expected: exit 0, and Playwright 38 passed.
- [ ] **Step 2: Run the random test at 3,000 seeds**, as a throwaway copy with `SEEDS = 3000`. Expected: 0 lost, devices never disagree, and partial highlights at about 1.5% as before (44 of 2,956).
- [ ] **Step 3: Remeasure size and speed** with the throwaway Chromium benchmark: the three documents in the table above, reloaded before measuring. Expected: sizes within 10% of the "Compact" column, and keystroke and Enter times no worse than "Records now". Delete the throwaway files afterwards.

### Task 4: Documentation

**Files:**

- Modify: `docs/adr/0006-recording-where-text-moves.md`
- Modify: `docs/superpowers/specs/2026-12-16-comments-design.md` (the paragraph "Every editor records where its edits move text")
- Modify: `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` §7.4 (only if it names `textMoves`)

- [ ] **Step 1: Amend ADR 0006.** Decision 1 names `textMoveSessions`: one array of encoded chunks per session, each dated. In Consequences, replace "by 7–12% after heavy restructuring" with Task 3's measured figures, and say that the old figure counted deleted text that undo kept in memory. Add: "Cleaning up old sessions is possible later without a format change, because chunks are dated; it isn't built, and records are still never removed." Add a line under the status: `Amended 2026-12-17 (maintainer): compact per-session storage.`
- [ ] **Step 2: Update the comments design and the spec** to name the new field.
- [ ] **Step 3: Run** `pnpm format:check`. Expected: pass.
- [ ] **Step 4: Commit** `docs: record text moves compactly, by session (ADR 0006)`
