# Recording where text moves: implementation plan

**Goal:** comments stay on their text because editors record where it moves, with nothing to repair.

**Spec:** `docs/superpowers/specs/2026-12-16-comments-design.md`, "Where a highlight is"; `docs/adr/0006-recording-where-text-moves.md`. Built natively, tests first, with one fresh review at the end.

## Constraints

- No new dependency and no migration. `CONTENT_SCHEMA_VERSION` goes from 1 to 2.
- Placement depends only on shared data, never on the order it arrived in: every device agrees.
- A keystroke costs no more than a lookup of what changed: never every thread, nor the whole document.
- Reading trusts nothing in either doc.

## Review focus

1. Two devices restructure the same paragraph offline, so its text ends up there twice: one highlight, the same on both.
2. Content and its records arrive separately, in one update, or records first.
3. Malformed or hostile records: wrong types, huge lengths, cycles.
4. The editor and Yjs briefly differ: a trailing paragraph, an unknown block, a viewer's editor. Nothing wrong is recorded.
5. Very long comments (the whole document) and long edit histories stay fast.

## Task 1: the record (`packages/editor/src/text-moves.ts`)

- `type LetterRun = { client: number; clock: number; length: number }`
- `TEXT_MOVES_FIELD = 'textMoves'`; `recordMoves(doc, moves: Move[])`; `class TextMoves` reads the array live, with `follow(runs): TracedLetters`.
- Tests: chains, both directions, part of a run, the same answer in any arrival order, malformed records, cycles.

## Task 2: recording (`text-index.ts`, `text-recording.ts`)

- `TextIndex` keeps the Yjs letters of each top-level block beside its ProseMirror node, and re-reads only blocks that changed.
- `TextRecording`, always in `editorExtensions`, writes a record for own edits (through ProseMirror's mapping) and for undo and redo (from Yjs's `redone`).
- Tests: every named edit; typing and deleting record nothing; a viewer records nothing; only this device's edits are recorded; records are not undone.

## Task 3: placing threads (`comment-anchors.ts`, `comment-tracking.ts`, `comment-threads.ts`)

- `Anchor = number[]`; `anchorFor(state, range)`, `placeThread(state, thread)`, `threadPlacements(state)`.
- Removed: `replaceAnchor`, `resolveAnchor`, `followText`, `hasItsEnds`, `mayRepair`, and `mayRepairComments` in `ContentEditor` and `DocumentScreen`.
- Tests: the existing named, offline and placement tests; the random test's limit becomes zero lost, after clearing the undo step that made the document.

## Task 4: against the real thing

- Live test: a highlight follows an offline edit through the real server. Timing in Chromium with 200 threads in 1,500 paragraphs.
