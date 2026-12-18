# Typing beside retyped letters (4.10d)

Short design. Slice plan row 4.10d; follows the comments-on-screen plan's Task 2 and decision Q1 (`docs/superpowers/plans/2026-12-17-comments-on-screen.md`).

## Why

When someone types over a commented phrase, the Yjs binding keeps letters the new text shares with the old ("brave new" → "bold" keeps the "b"), so 4.10c types those letters again: a copy goes in, the old letter is deleted, and the thread detaches. If someone else types among those letters at the same moment, their letter can land outside the run, away from where they typed. Every device still converges; the text is just wrong.

## Cause

`retypeIn` in `packages/editor/src/text-recording.ts` joins kept letters that sit side by side with the same formatting into **one** copy, inserted before the first of them. A letter typed between two kept letters is anchored to the first one; once that is deleted, Yjs places it after the whole copy. Reproduced with a two-doc Yjs script: typing between "a" and "b" of a retyped "ab" gives "abZ" in both client-ID orders, never "aZb".

## Goal

Someone typing among retyped letters lands where they typed, or at most one letter off. The maintainer accepted one letter off (2026-12-18): it is the same thing the 4.10c test already accepts at the edge ("Yb" or "bY").

Non-goals: exact placement (impossible while retyping: each copy is new text in the same gap as the other person's letter, and Yjs orders the two by client ID); formatting made at the same moment (4.10e, its own task; this change does not fix it when one letter is kept).

## Approaches

1. **One copy per letter, each just before its own letter (chosen).** Small, inside `text-recording.ts`. In the script, a letter typed into any gap of a 4-letter run lands exactly where typed or one letter off, depending on client-ID order; never outside the run.
2. **Stop retyping; mark kept letters as no longer the commented text in the record of moves.** Exact, and fixes 4.10e too, but reverses Q1, adds a new kind of record entry (likely a `CONTENT_SCHEMA_VERSION` increment under ADR 0006), and undo must clear the mark. Not chosen.
3. **Keep one copy per run and repair afterwards.** The repair is itself a concurrent edit with the same problem, and could arrive days later from an offline device. Dropped.

## Design

- `retypeIn` stops joining pieces: each letter gets its own `insert` just before it, then that old letter's `delete`, last letter first so earlier indexes don't shift. Same formatting, same transaction, origin, `addToHistory` and mutex as now, so it stays one undo step with the edit.
- **A letter is a code point, not a UTF-16 unit** (builder's call to keep): splitting an emoji's surrogate pair into two inserts makes Yjs write U+FFFD.
- Nothing else changes: `keptByBinding`, the record of moves, and the ProseMirror document.

## Tests

- `apps/web/src/editor/comment-tracking.test.ts`: two devices with set client IDs (the helper in `apps/web/src/test/comment-devices.ts` takes `clientId`), **both client-ID orders**. A types over a phrase keeping two or more letters at one end (for example "the cat" → "then"); B, apart, types into each gap of the kept run. Assert both texts match and B's letter is at most one place from where B typed, inside the run.
- Change the existing "while another device types beside the kept letter" test to vary client-ID order instead of which device syncs first, which doesn't affect the Yjs result.
- A kept emoji is retyped whole, and the documents still match.
- The existing undo, formatting and random-run tests still pass.
- Cost: a long kept run becomes one Yjs item per letter. Check a large paste that shares a long start with the text it replaces stays quick; optimize only if it doesn't.

Done when `pnpm typecheck && pnpm lint && pnpm test` pass, and the slice plan's 4.10d row says it was built. No migration, dependency or content schema change.
