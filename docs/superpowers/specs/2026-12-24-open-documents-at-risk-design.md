# Open documents at risk when signing out

Status: approved by the maintainer · 2026-12-24

**(call)** marks a decision the author made, not the maintainer. Follows the known limits of the [sign-out design](2026-12-24-sign-out-unsynced-design.md) (5.4), and changes parts of the [background upload design](2026-12-23-background-upload-design.md) (5.8).

## Why

Signing out gets two things wrong about open documents:

1. **False warning.** While someone else types in a document open here, signing out waits 10 seconds and names it, even for a viewer. Their changes are saved like the user's own, so they count as waiting. Each one also restarts the 3-second timer, so the check on the user's own last edit can be put off indefinitely.
2. **Missed loss.** An edit that failed to save on the device is only in the open document. The list of documents at risk is read from the database, so signing out can lose that edit without a word.

## Goals

- Changes received from the server never make a document wait.
- Someone else's typing never puts off the check on the user's own edits.
- An edit that is neither saved here nor known to be on the server is named before signing out.
- 5.2 (sync status) can read a list that doesn't flicker.

## Non-goals

- Failed saves in another tab (known limit, below).
- Edits the server refuses (5.3). They still count as at risk.

## Anti-goals

- Counting an edit the server lacks as uploaded.
- Slowing typing.
- The header blinking "Syncing…" while someone else types.

## Approaches (maintainer picked A, 2026-12-24)

|                                         | How                                                       | Trade-off                                                                          |
| --------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **A. Mark received changes (chosen)**   | Mark them as they are saved; they don't count as waiting. | Fixes both causes and suits 5.2. Relies on how `y-dexie` saves, so tests guard it. |
| B. Ask more often                       | Ask the server every 3 seconds even while changes arrive. | The next received change makes the document wait again.                            |
| C. Ask at sign-out, then stop receiving | Pause each document as the server answers, then check.    | Does nothing for 5.2, and needs more steps.                                        |

The missed loss has one sensible fix: ask the open documents.

## 1. Received changes

**Marking (`packages/editor/src/persistence.ts`).** `attachPersistence` takes an optional `isFromServer(origin)`. The app answers yes for changes a Hocuspocus provider applied. Their update rows are saved with `received: 1`, in the same write as the change, through a Dexie `creating` hook on `y-dexie`'s updates table. The field isn't indexed, so there is no new Dexie version.

"Received" means the server had it, the same meaning of "uploaded" as in 5.8.

**Counting.**

- `waitingContent`: a key waits when a row above `through` isn't marked. `last` becomes the number of the highest such row, so received changes don't make the uploader retry refused ones. It now reads the rows above `through`, not only their numbers.
- `markUploaded`: a marked row counts as on the server, so `through` moves past it whatever the snapshot says.

**When a mark is missing, the row counts as waiting.** That happens when `y-dexie` merges rows (every 5 minutes), and for rows saved by an older version of the app. So a mistake here causes an extra check, never a missed loss. The check below clears it within seconds.

**Asking the server (`content-connection.ts`).** Own and received changes get separate timers:

- **The user's own change:** 3 seconds after their last one. Received changes no longer restart it.
- **A received change:** within 5 seconds **(call)**, the app checks the device, not the server: it moves `through` past the marked rows and looks for anything left. Only if something is left does it ask the server. It checks again every 5 seconds while changes keep arriving. If the document closes or the connection drops first, it checks the device at once.

So nonstop typing by someone else normally asks the server nothing. After `y-dexie` merges rows, one ask clears the merged row, in whichever tab has the document open. That fits inside sign-out's 10-second wait, so nobody is warned (maintainer asked for this case to be covered, 2026-12-24). Each ask shows "Syncing…" for one round trip to anyone who can edit, which is why it doesn't ask every time.

## 2. Edits that failed to save

- **The connection** remembers whether the server has everything in the doc: yes when an answer contains the whole doc, no from the user's next change. Received changes and a dropped connection leave it as it is.
- **The content manager** gets `unsavedDocuments()`: the open documents where saving failed, for the content or the comments, and the server isn't known to have everything in that doc. It also tells listeners when this may have changed.
- **`documentsAtRisk(db, unsaved)`** counts those too, with the same rule as for content: a document with no row doesn't count.
- **Signing out** passes the list at every step: the first check, the wait and the last read. `clearLocalData` reads it again inside its transaction, so an edit that fails to save while the dialog is open is asked about too. A document drops off during the wait once the server confirms it.

Nothing new on screen: the dialog's "may not have uploaded" part names these documents.

## Known limits

- **A failed save in another tab** isn't counted. That tab shows its own banner. Covering it needs messaging between tabs, which 5.4 ruled out.
- **Another account signing in without the page reloading** clears the first account's documents without counting their unsaved edits. Signing in on the web always reloads the page. Desktop sign-in, which returns by deep link, will need to pass the list to `bindUser`.
- **Rows merged in the instant between sign-out's last check and the clear** would still bring up the dialog. That is a gap of milliseconds, once every 5 minutes, and nothing is lost.

## Tests (each written first, and seen to fail)

- **`packages/editor`:** a received change isn't waiting; the user's own edit is, with received ones before and after it; `last` ignores received rows; `markUploaded` passes received rows but stops at an own edit the snapshot lacks; merged rows count as waiting; a received change that completes an own edit whose predecessor was missing doesn't hide that edit.
- **`apps/web`, in-process server:** while a colleague types without pausing, a viewer's document never waits, and an editor's own edit stops waiting; received changes alone never ask the server; rows merged while a colleague types stop waiting after one ask, without a pause in the typing; an edit that failed to save is listed until the server has it, stays listed offline and on a read-only connection, and a received change that failed to save isn't listed.
- **`packages/sync`:** an unsaved document is at risk once, with its title; one with no row isn't; clearing refuses one missing from `discard`, including one that appears after the first check.
- **`apps/web`, sign-out:** the wait ends when an unsaved document's edit reaches the server; otherwise the dialog names it.
- **Playwright:** `sign-out.e2e.ts` gains signing out while a second person types: no dialog. Run at least 10 times alongside others. `background-upload.e2e.ts` still passes.

## Changes to other documents

- **5.4's design:** "Known limits" points here and keeps only what remains.
- **5.8's design:** received changes and when the server is asked.
- **`CLAUDE.md`:** `attachPersistence`'s new option in the interface list.

## Left to the builder

Names, file layout, and how the manager notifies.

## Maintainer actions

None: no migration, dependency, Dexie version or document schema change.
