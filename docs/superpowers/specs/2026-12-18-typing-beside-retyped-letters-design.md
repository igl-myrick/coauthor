# Typing beside retyped letters (4.10d)

**Outcome changed by 4.10e (2026-12-18):** the edit's whole replacement is now typed again after the deleted letters, so a letter typed inside goes before the replacement, as with a plain replace. See `docs/superpowers/specs/2026-12-18-formatting-retyped-letters-design.md`.

Short design. Slice plan row 4.10d; follows the comments-on-screen plan's Task 2 and decision Q1 (`docs/superpowers/plans/2026-12-17-comments-on-screen.md`).

**Outcome (maintainer, 2026-12-18): the behaviour stays as it is.** One copy per letter was built and measured, and was far too slow on large pastes. A letter typed inside text that someone else is typing over goes to the edge of the letters retyped there, much as Yjs puts a letter typed into replaced text at an edge of the replacement. The task adds tests that pin this behaviour in both client-ID orders. The first design, kept below under "Rejected", is what was built and measured.

## Why

When someone types over a commented phrase, the Yjs binding keeps letters the new text shares with the old ("brave new" → "bold" keeps the "b"), so 4.10c types those letters again: a copy goes in, the old letter is deleted, and the thread detaches. If someone else types among those letters at the same moment, their letter ends up outside where they typed it. Every device still converges.

## Cause

`retypeIn` in `packages/editor/src/text-recording.ts` joins kept letters that sit side by side with the same formatting into **one** copy, inserted before the first of them. A letter typed between two kept letters is anchored to the first one; once that is deleted, Yjs places it after the whole copy: "brave new" → "brand new" with "Z" typed between "b" and "r" gives "braZnd new", in both client-ID orders.

## Why that is acceptable

Where the letter was typed no longer exists: the other person replaced that text. Yjs itself, with no kept letters, puts such a letter at an edge of the replacement; here it goes to the edge of the retyped letters, inside the replacement.

- In Yjs, replacing "brave new" with "brand new" with no kept letters gives "Zbrand new" (delete, then insert) or "brand newZ" (insert, then delete), in both client-ID orders (two-doc script, 2026-12-18). Today's "braZnd new" is no further from where it was typed.
- Peritext and engines built on it (Automerge, Loro) handle comments as marks with rules for their edges; ADR 0006 rejected comments as marks, and replacing Yjs is out of scope. Not checked here: where they put a letter typed into replaced text.
- Collabora Online, LibreOffice's online editor, has no concurrent edits to merge: one server process holds each document and applies everyone's edits in turn, which rules out offline editing. Desktop LibreOffice Writer has no live co-editing.

## Measurements (Chromium, `vite dev`, 2026-12-18)

Select all in a 40-paragraph, 80,000-character essay and paste over it. Work from the paste to the end of its task, four runs each.

| Version                                                | Revised essay (one word changed a paragraph) | Identical essay | Yjs items a revised paste adds |
| ------------------------------------------------------ | -------------------------------------------- | --------------- | ------------------------------ |
| Today (one copy a run)                                 | 40–64 ms                                     | 20–25 ms        | 160                            |
| One copy a letter                                      | 4.9–32 s                                     | 0.4–0.8 s       | 159,608                        |
| One copy a letter, runs over 32 in 32s                 | 78–105 ms                                    | 41–71 ms        | 5,108                          |
| One copy a letter, only commented letters (50 threads) | 54–113 ms                                    | 35–48 ms        | 1,760                          |

A paste with nothing kept took 40–80 ms in every version. Items stay in the document for good.

## Rejected

1. **One copy per letter, each just before its own letter.** A letter typed inside the run lands where typed or one letter off. Too slow and too large on big pastes (above). Written as one `applyDelta`, since `Y.Text.insert` with formatting walks the text from its start each time.
2. **Copies per letter for runs up to 32, then copies of 32.** About twice today's paste cost and 30 times the items, for a precision other editors don't offer.
3. **Re-type only letters a thread is on.** Closest to today's speed, but the recorder must read the threads; a thread made offline at the same moment keeps a stray highlighted letter; letters the binding kept elsewhere lose their record.
4. **Stop re-typing; mark kept letters in the record of moves.** Reverses Q1; a later comment on the same letters would lose them unless anchors carried a version of each letter.
5. **One copy per run, repaired afterwards.** The repair is itself a concurrent edit with the same problem.

## Tests

- `apps/web/src/editor/comment-tracking.test.ts`: two devices, **both client-ID orders**; one types "brand new" over "brave new" while the other types "Z" between "b" and "r", or "r" and "a". Both devices match, and "Z" is at the edge of the retyped "bra": "braZnd new".
- The existing "while another device types beside the kept letter" test varies client-ID order instead of which device syncs first, which never changes a Yjs result.
- Undoing the typing over, with "Z" typed inside, leaves both devices matching.
- `apps/web/src/editor/text-recording.test.ts`: a kept emoji is retyped whole, and the documents still match.

No change to `packages/editor`, and no migration, dependency or content schema change.
