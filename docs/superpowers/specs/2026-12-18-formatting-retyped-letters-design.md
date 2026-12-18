# Formatting retyped letters (4.10e)

Short design. Slice plan row 4.10e; follows 4.10d (`docs/superpowers/specs/2026-12-18-typing-beside-retyped-letters-design.md`) and the comments-on-screen plan's decision Q1.

## Why

When someone types over a commented phrase, the Yjs binding keeps letters the new text shares with the old ("brave new" → "bold" keeps the "b"), and 4.10c types those letters again so the thread detaches. If someone else formats those letters at the same moment, the result depends on Yjs client IDs. B bolds "brave" while A types "bold" over "brave new", and both devices end up with either "bold" or "**b**old".

The copy of "b" goes in just before the old "b", which is the same gap where B's bold starts, so Yjs orders the two by client ID. For the same reason a letter typed among the kept ones lands at their edge ("braZnd new", 4.10d).

## Goal

Typing over text merges with edits made at the same moment **exactly as a plain replace does**: as if the binding had deleted the old text and inserted the new, keeping nothing. The maintainer chose this outcome (2026-12-18): "not bold, like a replace".

What a plain replace does in Yjs (two-doc checks, 2026-12-18):

- B bolds "brave": "bold" is not bold, in both client-ID orders.
- B's bold reaches the end of the replaced text ("new", "brave new"): the whole replacement is bold or not, by client ID. The new text and the end of B's bold go into the same gap. That is Yjs's behaviour for any replace, and stays.
- Formatting never covers part of the replacement.
- A letter typed inside the replaced text goes to an edge of the replacement ("Zbrand new" or "brand newZ"). This replaces 4.10d's "braZnd new".

Non-goals: carrying B's formatting onto the replacement; deciding the end-of-range case above.

## Approaches

Compared on 184 two-doc runs with Yjs alone (`brave new` typed over with "bold", "snow", "brew" and "brand new"; the other person types "Z" at each place from 5 to 16, or bolds one of 11 ranges; both client-ID orders). The count is the runs whose result differs from a plain replace.

| Where the copy goes                                                                | Differs |
| ---------------------------------------------------------------------------------- | ------- |
| Today: before each kept letter                                                     | 113     |
| Next to the new text (after a kept first run, before a kept last run)              | 34      |
| After each kept run                                                                | 25      |
| **Chosen:** the edit's whole new text, as one copy, after it, then the old deleted | **0**   |
| No re-typing (for reference)                                                       | 112     |

Option 1 was chosen (maintainer, 2026-12-18). Rejected: copying next to the new text (kept last letters still differ) and leaving it as is.

## Design

- **What is re-typed:** in each `Y.Text` where the edit left letters the binding kept (`keptByBinding`), the region around them. It runs from the first such letter to the last, together with the letters this edit just typed that touch them (this device's client, clock from `this.clock` on). It is the stretch the binding's `simpleDiff` wrote. Old letters ProseMirror kept are never in it; they keep their IDs and records as now. One exception, found in the final review: the binding's diff runs over the whole text, so typing "brave" over "brave new" keeps the space after "brave" where ProseMirror kept the one before "world". A letter at a place ProseMirror kept whose ID isn't the one ProseMirror kept there counts as kept by the binding.
- **How:** in the existing `retype` transaction (binding origin, `addToHistory`, inside `binding.mux`), one `applyDelta` per text: `retain` to the region, `delete` its length, then `insert` its letters in formatting segments, each with the attributes it has now. That is the binding's own delete-then-insert. Yjs places the insert after the deleted letters, as in a plain replace.
- **Unchanged:** `keptByBinding`, the moves record (still written from letters read after the re-type), undo as one step with the edit, and the ProseMirror document.
- **Cost:** still one copy a region; the letters just typed are written a second time. A select-all paste over an 80,000-character essay must stay close to today's (below).

## Known limit

In the case above, the space ProseMirror kept is already deleted by the binding when re-typing runs. Someone typing or formatting at that space, or the letter after it, at the same moment can see their edit land at the other edge of the replacement. In the final review's fuzz, 15 of 1,728 runs differed from a plain replace, all of this kind; every device converges. Formatting the typed-over phrase itself comes out as with a replace.

## Tests

- `apps/web/src/editor/comment-tracking.test.ts`, two devices in **both client-ID orders**:
  - B bolds "brave" while A types "bold" over "brave new": "Hello bold world", nothing bold, on both.
  - B bolds "new" while A types "snow" over it: both devices match, and "snow" is wholly bold or wholly plain.
  - The 4.10d tests are updated to the plain-replace results: "Z" inside the kept letters goes to an edge of the replacement. The undo test still puts "Z" back where it was typed, if it does.
- `apps/web/src/editor/text-recording.test.ts`: the existing formatting, emoji, "is one undo step" and "records no move" tests still pass. The existing typing-over tests also pass, among them "keeps marks with attributes on the kept letters" and "several kept letters at either end".
- **Paste guard (new, Chromium):** `apps/web/e2e/paste-typing.e2e.ts`, from the 4.10d measurement. It selects all in a 40-paragraph, 80,000-character essay and pastes a revised and an identical version. A version with nothing in common is pasted as the baseline. The guard fails if a revised or identical paste's median work exceeds twice the baseline's plus 16 ms. 4.10d measured today at 40–64 ms for revised, 20–25 ms for identical and 40–80 ms for the baseline, against 5–32 s for one copy a letter. The figures are logged, and the guard joins the Chromium project's list.
- The existing speed unit test ("of a long paragraph of many pieces…") passes unchanged.

## Docs

- Slice plan rows 4.10d and 4.10e.
- The comments design's known limits (about line 152).
- 4.10d's design gets a line saying 4.10e changed where the letter goes.

No migration, dependency or content schema change: this changes only which letters are re-typed and where.
