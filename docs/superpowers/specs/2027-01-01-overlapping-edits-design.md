# Overlapping offline edits (task 5.9): design

Status: approved by the maintainer · 2027-01-01

**(call)** marks a decision the author made, not the maintainer. "The spec" means `2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`. In the examples, "you" were offline and Ana was not.

## Why

Two people rewrite the same sentence, one of them offline, and it merges into nonsense (maintainer, 2027-01-01). Yjs keeps both people's letters, so "The launch has moved to May" and "We expect to launch in early April" become "We expect to launch in early Aprilhas moved to May". Ana sees that appear in her document, possibly days before you open yours, because changes upload in the background (5.8).

## Goals

- Nobody reads a sentence that nobody wrote, except in the cases under "Known limits".
- The wording already in the shared document stays. Yours is kept for you to choose (maintainer).
- All your other edits arrive, including a rewording of text that Ana only moved (maintainer, 2027-01-01). A plain merge loses it: Enter and headings delete the old text and write a copy, and your letters stay with the old one.
- Your wording is never lost silently: not by a crash, a failed save, or signing out.

## Non-goals

- Two people typing in the same sentence while both are connected. They see each other's cursors.
- Holding back a person's edits until they choose. Rejected on 2026-12-17: later edits build on them.
- A history of versions, or showing the other person what you had written.
- Overlaps in comments or titles.

## Anti-goals

- A mark on a sentence that reads fine, such as when one person only made it bold. People would learn to ignore the marks.
- Ana's text, cursor or comments disturbed by your reconnecting.
- Syncing that stops because this feature failed.

## Constraints

- Two **new Dexie versions**, each for a local table: `version(5)` in 5.9a and `version(6)` in 5.9b. No Postgres migration and no dependency.
- No node, mark or attribute changes. `CONTENT_SCHEMA_VERSION` stays as it is: an app that doesn't record names only causes "Someone" to show (§5).
- Content is only changed through Yjs updates, never by direct writes. Permissions are unchanged.

## Approaches

|                                                 | How                                                                                                                                                         | Trade-off                                                                                                                            |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Fix before sending (chosen, maintainer)**     | On reconnecting, the device fetches the server's version, merges on the device, puts overlapping sentences back to the shared wording, and only then sends. | Ana never sees nonsense. Your wording of those sentences is out of the document until you choose it, and exists only on that device. |
| Merge, then mark for the person who was offline | As the slice plan first said.                                                                                                                               | Simplest, but Ana sees a broken sentence, unexplained, until you open the document.                                                  |
| Merge, then mark for both                       | Both versions are stored in the shared document.                                                                                                            | Either can fix it, but the document grows, everyone with access receives the replaced text, and outdated apps are locked out.        |
| Hold the overlapping sentence back              | Send everything except it.                                                                                                                                  | Impossible: Yjs sends each session's edits in order, so everything written after it would wait too.                                  |

This **changes the slice plan's 5.9**, which said edits still merge as they do now.

**Tried in a throwaway test** (2026-12-31, not kept). Against the real collaboration server, Ana saw the broken sentence with a plain merge and never with this. In 400 random pairs of edits to words, 257 plain merges came out wrong and none of these did, with every fix reaching Ana as one update. No comment was lost because of it. The server asks for a client's edits before sending its own, so the fetch must be a separate step. Not covered at random: Enter, headings and lists.

A second test (2027-01-01) had Ana edit again during the gap, in 400 random pairs: 139 came out garbled without the repair and none with it. It needed the rule for text that one side reworded and the other only moved (§1), as the fix itself moves text. It ran in memory, so the timing over a real connection is still to be tested.

## 1. What counts as an overlap

Both sides are compared with the **base**: the content as of when the two were last the same (§2).

- **The unit is the sentence** (maintainer), found with `Intl.Segmenter` in the base text, never across two blocks. A heading, list item or paragraph without a full stop is one sentence. **In a code block the unit is the line (call).**
- **A side changed a sentence** when letters of it are gone, letters were put inside it, or it was split or joined. A new sentence before or after it is not a change to it.
- **Letters are compared by their Yjs IDs, following the text move records** (ADR 0006), so Enter or a heading, which rewrite the text beneath, don't count as rewording.
- **Formatting alone never counts** (maintainer), nor does a change of block type.
- Sentences that one edit changed together, such as two joined into one, are **one overlap**.
- **If both sides ended with the same text**, it is put right without a mark (call). A plain merge would say "MayMay".
- **A whole block that one side deleted** and the other changed is one overlap, about the block.

| You                              | Ana        | In the document                              | Your mark offers                      |
| -------------------------------- | ---------- | -------------------------------------------- | ------------------------------------- |
| reworded                         | reworded   | Ana's wording                                | your wording                          |
| deleted it                       | reworded   | Ana's wording, **brought back** (maintainer) | deleting it                           |
| reworded                         | deleted it | stays deleted                                | your wording                          |
| deleted it                       | deleted it | stays deleted                                | no mark                               |
| moved it with Enter or a heading | reworded   | Ana's wording, in your new structure         | your wording, if you also reworded it |

**Reworded by one, only moved by the other (maintainer).** This isn't an overlap and gets no mark. The reworded text goes where the sentence is now, whichever of you moved it, by the same kind of fix. So after the fix, every sentence that only one side reworded has that side's words. If the sentence's new place can't be found, it is treated as deleted by the one who moved it, and so as an overlap (call).

**A sentence split or joined across blocks (call).** Enter between two sentences only moves text. Enter inside one changes it. If that is an overlap, Ana's wording comes back whole, in one block, and your break falls after it. If Ana split the sentence, her two blocks stay. "Yours" keeps the blocks it had, and Use mine recreates them.

A block brought back goes after the nearest block before it that is still there, or first in the document. A list item whose list is gone comes back in a list of its own, of the same type (call).

## 2. The base

The base is the content **as it was when this device stopped being connected**. Changes received before then are in it, or edits made after reading them would look like overlaps.

- It is stored in a new local table, `contentBases`, one row per document, as bytes. It must be a real copy, since Yjs discards deleted text.
- **It is taken** when the content's connection drops, or when a document is opened that isn't connected yet, if the document has none. It only has to be stored once there is an edit of yours to compare.
- **The server's version corrects it.** Some of your edits in it may not have reached the server: those typed just before the drop, or left waiting when the app was last closed. So once the server's version is fetched (§3), letters in the base that the server never received count as yours, and letters you had deleted that the server still has count as part of the base. Nothing needs to know at the time which edits had arrived.
- It is removed once the server has everything, and after a fix, once the two seconds of §3 are over.
- **Typing must not get slower.** The existing typing guard still passes.
- **Without a base,** as when writing it failed, edits merge as they do today.

**Short drops merge as today (call):** when the connection of an open document drops and is back within 30 seconds, counted from the drop. Otherwise a flicker while you and Ana both type in one sentence would take your words out from under you. A document opened before it is connected has no such exception, as its content may be a week old.

## 3. Reconnecting

For a document with a base and content edits waiting, unless it was a short drop (§2), before its content connection starts:

1. **Fetch** the server's version into an empty doc, over a connection of its own, which sends nothing. `fetchServerVersion` gives up when the person may edit, so this needs a variant that doesn't.
2. **Work it out on a scratch copy**: merge, find the overlaps and the rewordings that a move would lose, and make the fix.
3. **Save everything in one transaction:** the merge and the fix as one update to the stored content, the overlaps (§4), and the fetched server's version as the new base. If what is stored, or the open document, has changed since step 2, write nothing and go back to step 2.
4. **The open document takes it from there,** in one step, as it takes an edit made in another tab.
5. **Connect as usual.**
6. **Repair what Ana changed meanwhile** (maintainer, 2027-01-01), below.

**Changes made during the gap.** Ana can edit a sentence you changed after the fetch, before yours reaches her. So the device keeps the fetched version until two seconds **(call)** after the server has your changes. Changes of others that arrive until then count as made without having seen yours. If they touch a sentence you changed, the same fix runs again, with the fetched version as the base and that version plus their changes as the server's. Ana's wording stays and yours gets a card.

- Ana may see the garbled sentence for a moment before it is put right.
- A repair has a gap of its own, so it is watched in the same way, until a gap passes without such a change.
- If Ana did see yours and changed that sentence within the two seconds, it counts as an overlap all the same. Nothing is lost (accepted, maintainer).
- The fix and its overlaps are saved together here too, as in step 3.
- If the app closes or the connection drops within the two seconds, the stored base is still the fetched version, so the next reconnect finds the overlap. It is therefore removed only once the two seconds are over.
- A document uploaded in the background stays open for the two seconds.

The rest of the rules:

- **The fix keeps Ana's letters that are still there**, and adds back only those your edits deleted. It records them as text moves, so comments follow, and removes your letters from that sentence. Replacing the sentence whole would lose Ana's cursor and her comments.
- **It works for open and closed documents.** For closed ones the background upload does it.
- **One at a time per document, across tabs**, with a Web Lock. Two tabs doing it would add the text twice. A tab that waited starts again from what is stored, and usually finds nothing to do. Without Web Locks, edits merge as today.
- **A crash at any point is harmless.** Before the transaction nothing has happened. After it, the fix, your wording and the new base are all there. The new base also means that, if the connection drops before the upload finishes, only what Ana changes after that can overlap.
- `y-dexie` saves each update in a transaction of its own, so this needs a new function in the persistence interface, which adds the update as `saveMissing` does.
- **If the fetch fails because the connection dropped,** it is tried again on the connection's usual delays, and nothing is sent meanwhile. **If it fails three times in a row while connected (call),** or saving the overlaps or making the fix fails, the document syncs as it does today.
- **If the content is read-only** (a lowered role, Trash, an outdated app), none of this happens: 5.3's rules apply.
- While it runs, the header says "Syncing…".
- **With the document open, the undo history is cleared when an overlap was fixed (call).** Undoing an older edit could otherwise bring half of your sentence back.
- The caret stays where it was. If that text is gone, it goes to the start of the sentence.
- It must not freeze the page: under 200 ms for 1,500 paragraphs **(call)**.

## 4. What is kept

A new local table, `overlappingEdits`, one row per overlap: the document, when it was found, the three versions (before, theirs, yours) with their formatting, who else changed it (§5), and where it is.

- **Where it is** is stored as a comment's anchor is, and follows the text the same way. For text Ana deleted, it is the letters beside the gap.
- **It stays until you choose** (maintainer). It never expires and isn't sent to the server.
- **Signing out** names these documents and asks first (maintainer), as `documentsAtRisk` does for edits set aside. Waiting can't help them.
- **Purge, losing access and leaving** remove these rows and the base, in the same transaction as the content. Leaving warns first, as for changes that haven't uploaded. Trash keeps them.
- **When the content is replaced by the server's version** (5.3), the base goes and the overlaps stay.
- They don't make a document "waiting".

## 5. Whose change it was

- **The first edit of each editing session records whose it is** (maintainer): a `Y.Map` in the content doc, from the session's Yjs client ID to the user's ID. Opening a document without editing writes nothing. It is never undone, and copies and exports leave it out.
- **Names come from the profiles on this device**, as for comments. Several people are "Ana and Ben", or "Ana and 2 others".
- **If it was you,** on another device, the card says "You also changed this on another device", and the labels are "Other device's" and "Keep other device's" (call).
- **"Someone"** is shown, with "Theirs" and "Keep theirs", when nothing says who: edits from before this release, and **changes that only deleted text, because Yjs doesn't say who deleted something**.
- The record is a hint, not proof. Someone with edit access could write a false one with a modified app (accepted, maintainer). Nothing may use it to decide permissions.

## 6. What you see

Only you, and only on this device.

**A banner** at the top of the document, for as long as there are overlaps:

> ⚠ 2 of your offline edits overlap with someone else's. **[Review]**

"1 of your offline edits overlaps with someone else's." Review goes to the first, in document order. It follows the banners about access and saving (call).

**A marked sentence and its card** (maintainer, layout and words):

```
▎The launch has moved to May.

Ana also changed this while you were offline
Before: The launch is planned for March.
Ana's:  The launch has moved to May.
Yours:  We expect to launch in early April.
[Use mine] [Keep Ana's]
```

- The marked line is the document's own text. The mark is a bar and an underline, different from a comment's highlight, and not by color alone.
- **Use mine** replaces the marked text with yours, formatting included, as an ordinary edit that can be undone. **Keep Ana's** changes nothing. Both remove the mark and say so to screen readers. Undoing Use mine brings back the text, not the mark (call).
- **If the sentence has changed since**, a fourth line, "Now:", shows it, and the second button is **Keep current** (maintainer).
- **You had deleted it:** "Yours: deleted", and the button is **Delete it**.
- **Ana had deleted it:** "Ana's: deleted", and the card sits at the gap. Use mine puts your text there.
- **Its place is gone,** because the text around it was deleted too: the card comes last, under "Text no longer in the document". It offers **Copy my wording** and **Dismiss** (call).
- **If you can no longer edit,** it offers the same two (maintainer: you can still copy your wording).

**Where cards go (call):** as a comment's thread card does (4.10f). One card at a time beside its text on desktop and tablet, and a bottom sheet on phones. Clicking the marked text or Review opens it. Only one card is open, a thread or an overlap. Next and Previous appear when there are several. Overlap cards aren't in the Comments panel.

**Opening and closing** never moves focus or scrolls, unless you asked for it. If the document was open as it reconnected, the banner is announced once.

**In the document list (call):** the row has a "Review" badge, after "Not saved" and before "Waiting". The rail says "1 document to review" where it would otherwise say "All changes synced".

## Known limits

- If Ana edits the same sentence between the fetch and the moment yours reaches her, she may see it garbled briefly, until it is repaired (§3). If her change takes more than two seconds to arrive, it isn't repaired.
- If Ana's cursor is inside a word you had deleted, it moves to the start of the restored text.
- Short drops merge as today. So may edits made before the app updated, where both of you deleted the old wording: it is gone, so there is nothing to compare with.
- A device with an older version of the app merges as today.
- Two people both offline: the second to reconnect gets the mark.
- The base takes as much space as the document's text, for as long as edits wait.

## Tests (each written first, and seen to fail)

- **`packages/editor`, finding and fixing:** every row of §1's table; a rewording kept when the other side made a heading or a list of it, or pressed Enter before it, in both directions and without a mark; the same text on both sides; formatting only; a new sentence beside; joined and split sentences; code blocks, lists and nested lists; restored formatting and links. Comments stay on their text, and other letters keep their Yjs IDs. Convergence when the updates arrive in different orders.
- **At random:** at least 400 pairs of edits, with Enter, joins, headings and lists too. Each sentence both changed has the shared wording, each changed by one side has that side's, and all devices agree.
- **The base:** an edit made offline; edits on their way at a drop, both those that arrived and those that didn't; changes received before it; edits left waiting when the app was last closed, then a day offline; and a failed write.
- **`packages/sync`:** the new version keeps existing data; clearing on purge, revocation, leaving and sign-out; `documentsAtRisk`.
- **`apps/web`, live server:** Ana receives one update and never the broken text; the same through the background upload; a dropped fetch sends nothing; three failures sync as today; a lowered role; two tabs fix it once; a crash before and after the transaction; a drop after it, before the upload finishes; a 2-second drop after minutes of typing; Ana editing the same sentence between the fetch and the send, and again during the repair; the app closed within the two seconds; a document typed in before it first connects.
- **`apps/web`, components:** each card, its words and buttons; names, "Someone", you on another device; the banner, badge and rail; keyboard, focus and announcements; phone width; contrast in both themes.
- **Playwright (`overlapping-edits.e2e.ts`, in a CI topic):** you and Ana reword one sentence while you are offline; Ana never sees anything else; you review it and use yours, and Ana sees that. Again with the document closed. At least 10 runs alongside others.

## Order of work

Two branches (call), so names start being recorded as early as possible:

1. **5.9a:** recording whose session it is, and storing the base. Nothing visible.
2. **5.9b:** finding, fixing (rescued rewordings included) and showing. The fix can't ship without the card, or wording would vanish unexplained.

## Changes to other documents

- **Slice plan:** 5.9's row, split as above.
- **ADR 0007:** the shared wording wins, and the fix is made before sending.
- **The spec:** §5 (the two tables) and §7 (reconnecting).
- **`GLOSSARY.md`:** "Overlapping edits", avoiding "conflict".
- **Design system:** the card, the mark, the banner, the badge and the rail's words.
- **`CLAUDE.md`:** the new functions in the content persistence interface.

## Left to the builder

Names, file layout, how the base is captured cheaply, the lock's name, how versions are encoded, and the exact styling within the design system.

## Maintainer actions

None outside the repository: no migration to push.
