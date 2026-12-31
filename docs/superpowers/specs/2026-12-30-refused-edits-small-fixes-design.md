# Refused edits, small fixes (task 5.3b)

Status: approved by the maintainer · 2026-12-30

Five gaps left by [5.3](2026-12-24-refused-edits-design.md) ("the 5.3 design"). The maintainer chose the approach and the words on 2026-12-30. **(call)** marks a decision the author made.

## Goals

- When the server refuses edits, the copy that is set aside also has edits a tab couldn't save on the device.
- The "Not saved" dialog reads correctly, and says when it is saving.
- Tabs catch up with each other after a failed database read.

Not goals: what a full device does to the local database (5.13), and any change to the server, the database version, the document schema or the dependencies.

## 1. An edit another tab couldn't save

**Problem.** A tab that fails to save an edit keeps it only in memory. If another tab resets the document first, its copy lacks that edit. The first tab then switches to the server's version, and the edit is gone without a message.

| Approach                                                     | Trade-off                                                                                            |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| **A. The tab with the unsaved edit does the reset (chosen)** | One complete copy. Other tabs wait, so the refused text may stay on screen longer.                   |
| B. That tab sets aside a second copy afterwards              | No waiting, but two nearly identical copies, and saving the second can fail on the same full device. |
| C. Only a message                                            | Simplest, but the edit is still lost.                                                                |

**Design**

- A tab holds a shared Web Lock for a document while it has edits that are neither saved on the device nor on the server. That is the same test as `unsavedDocuments`. It lets go when that ends or the document closes, and the browser lets go if the tab crashes.
- The lock covers the content and the comments together **(call)**, because replacing either one closes both in every tab.
- Before a reset, a tab without such edits looks for the lock: once at the start, and again just before the swap, since fetching the server's version can take up to a minute. If another tab holds it, nothing changes, and the tab tries again as after any failed reset: 30 seconds later.
- A tab with such edits of its own never waits. Otherwise two such tabs would wait for each other forever. _(Replaced by 5.16: it saves its own first, then waits for others; [design](2026-12-30-save-again-design.md), §4.)_
- Without Web Locks, everything stays as it is today.

**A commenter's unsaved comment** (maintainer, 2026-12-30). Resetting the content closes the comments too, so a comment that is neither saved nor on the server would go with it. While the user may still comment, a content reset waits, in the same way, until the server has such a comment. It doesn't wait if the server refuses the comments' connection. A viewer's reset doesn't wait, since the server would never take the comment. _(Replaced by 5.16: for either role, such a comment is saved on the device first, and the reset waits only while that fails.)_

The other way round, a comments reset waits while this tab's content has such edits, until the content's own reset has set them aside **(call, from the review)**. The content resets first anyway, but that can fail. In an outdated app, whose content can't be reset, the refused comments stay until the app is updated.

**Limits**

- If two tabs each have edits they couldn't save, the first to reset keeps its own, and the other's are lost, as today.
- An edit that fails to save during the swap itself can still be lost.
- If the tab with the edit can't reset, for example because the device is still full, the others wait until it can or is closed.
- When someone becomes a viewer, a comment that couldn't be saved on the device isn't in the "Not saved" notice.

These come from one cause: a save that fails on the device is never tried again. [5.16](2026-12-30-save-again-design.md) changed that: the first and the last of these limits are gone, and an edit that fails during the swap itself can still be lost.

## 2. Saving, for a screen reader

When "Save as a new document" starts, the dialog's own status line says `Saving as a new document`. A press that does nothing, such as while offline or already saving, says nothing.

## 3. Why a rename was refused

Only for a rename the server refused as `forbidden`:

| The user's role on this device now | Words                                    |
| ---------------------------------- | ---------------------------------------- |
| Viewer or commenter                | `Your role was changed to {role}.`       |
| Anything else                      | `Your role didn't allow it at the time.` |

The words follow the role while the dialog is open. Other refused changes keep their words.

## 4. Another tab's edits after a failed read

When the read that lets another tab's edits into the open document fails, it is tried again after 1 second, and so on until one works, the content is replaced or the document closes. A new edit arriving meanwhile still tries at once. The edits stay in order, and none is applied twice.

## 5. Two full stops

`Set aside {date and time}.` leaves out its own full stop when the time already ends in one, as in "3:05 p.m."

## Tests (each written first, and seen to fail)

- **Reset** (`reset-refused.test.ts`): another tab holds the lock at the start, or takes it during the fetch: nothing changes and the outcome is `failed`. A tab with unsaved edits of its own resets anyway. Without Web Locks it resets. An unsaved comment holds up a commenter's content reset until the server has it, and not a viewer's.
- **Two tabs, in-process server** (`content-manager.live.test.ts`): one tab's edit fails to save, then the role is lowered. There is one copy, it has that edit, and both tabs show the server's version. The lock goes when the server has the edits, and when the document closes.
- **Persistence** (`persistence.test.ts`): a read fails once, and another tab's edit arrives without a further edit. After the document closes, nothing is tried again.
- **Dialog and words** (React Testing Library and unit): the announcement, and its absence offline; both rename reasons, and a role that changes while the dialog is open; the date line with a Canadian and a US time.

The failures are simulated. No browser test is added **(call)**: a browser can't be made to fail one save reliably. The existing `refused-edits.e2e.ts` is run again.

## Changes to other documents

- **5.3 design:** §2 "Two tabs" and §5 point here.
- **Rejected changes design:** the rename's reason.
- **Slice plan:** 5.3b is marked done, with this design.

## Left to the builder

Names, how the lock is looked up, and where the role is read.
