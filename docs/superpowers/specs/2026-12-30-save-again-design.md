# Save again on the device: design

**Task:** 5.16 of the [slice plan](2026-12-04-v1-slice-plan-design.md). **Date:** 2026-12-30. **Builds on:** [full device findings](2026-12-30-full-device-findings.md) (5.13), [refused edits, small fixes](2026-12-30-refused-edits-small-fixes-design.md) (5.3b).

Points marked **(call)** were decided while writing this, not by the maintainer.

## Why

When saving an edit on the device fails, it is never tried again. The edit stays in the open document, but on the device everything typed after it is unreadable too, as each change builds on the one before. Unless the server has it, all of that is lost when the document closes, and it closes as soon as the person opens another one.

## Goals

- Once the device can save again, it has everything the open document has, without anyone doing anything.
- Leaving a document doesn't lose edits that are saved nowhere. Closing the tab asks first.
- Resetting a document after a lowered role leaves no such edit or comment out.

**Not goals:** making room on a full device, opening a document that isn't on a full device yet, and any change to the server, the database version, the document schema or the dependencies.

## 1. Saving again

| Approach                                   | Trade-off                                                                                      |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| **A. Save what the device lacks (chosen)** | One update holds everything missing, whatever failed. Each try reads the stored document.      |
| B. Keep the failed edits, save each again  | The list grows while the device is full, and one failure that is missed leaves a gap for good. |
| C. Attach the document to its storage anew | Reuses the loading code, but if that fails too, the document stops saving altogether.          |

In `packages/editor`'s persistence, for the content and the comments alike:

- In one transaction, it reads what is stored, works out what the open document has beyond that, deletions included, and adds it as one update. If nothing is missing, it writes nothing.
- It does so 1 second after a failure, then after 2, 4, 8 and 16 seconds, then every 30 **(call)**. An edit that saves normally meanwhile is a sign of room, so it tries at once. If that try fails, as when a letter fits but a paste doesn't, further saved edits start none for 1 second, and the next regular try stays when it was due. The error's name isn't looked at: browsers differ, and in Firefox a try can fail even when there is room.
- The document counts as saved again only when a try succeeds and no edit failed while it ran. `saveFailed` then goes back to false, and whoever watches it hears of that too.
- If the content was replaced since the document was opened, the update is refused, as any other edit is (`refuseReplaced`).
- What it saves counts as waiting for the server, even if some of it came from there. Asking the server settles that, as it does for merged rows. A successful save changes nothing in the open document, so it starts that check itself.
- It stops when the document closes, is replaced or is removed from the device.

## 2. Leaving the document (maintainer, 2026-12-30)

**Inside the app.** A document that no screen needs any more stays open in the background while it has edits that are neither saved on the device nor on the server. It goes on trying both, without a time limit, and then closes. Opening it again shows the same document, with the edits. It also closes, as today, when the user signs out (which already warns about these edits), when another user signs in, or when the document is removed from the device.

The person isn't shown as present there meanwhile. The rail already counts it among the documents waiting.

**Closing or reloading the tab.** While any document has such edits, the browser asks its own question ("Leave site?"; its words can't be changed). It is there only while needed, and covers the app's own Reload and Update buttons too **(call)**.

**Limits:** a browser asks only after the person has clicked or typed in the page, and Safari on iPhone and iPad doesn't ask at all. A crash still loses the edits. In Electron, this event stops a window from closing without a question, so the desktop app needs its own: a note goes to its milestone.

## 3. The banner

It goes when everything is saved on the device. Its words now ask for more than is needed, as the document may be left:

| When    | Now                                                                                       | Proposed                                                                                |
| ------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Offline | Couldn't save changes on this device. Keep this document open and go online to sync them. | Couldn't save changes on this device. Keep the app open and go online to sync them.     |
| Online  | Couldn't save changes on this device. Keep this document open until it says Saved.        | Couldn't save changes on this device. Keep the app open until this document says Saved. |

A screen reader hears it appear, as today, but not go **(call)**: the status line says how the document stands.

## 4. Before a reset

A reset, after a lowered role, reads what is stored on the device. So everything is saved there first:

1. The tab saves again, for both the content and the comments. If that fails, the reset is put off as after any failure, for 30 seconds.
2. It then waits, as in 5.3b, while another tab holds the lock for unsaved edits. That tab saves by itself and lets go.
3. Both are checked again just before the swap.

This replaces 5.3b's rule that a tab with unsaved edits of its own never waits. That rule kept two such tabs from waiting for each other. Now neither starts waiting until its own are saved.

The first two limits of 5.3b go: two tabs that both have such edits, and a viewer's comment missing from the "Not saved" notice.

**While the device stays full**, the document isn't reset, and the refused edits stay on screen, read-only. The reset would write the copy it sets aside to the same device, so it would most likely fail anyway. In 5.3b, a viewer's unsaved comment didn't hold up the reset, because the server would never take it. Now it does, as it can be saved on the device.

**Without Web Locks**, other tabs aren't waited for, as today.

## Limits

- An edit that fails to save during the swap itself can still be lost.
- If the device stays full until the tab is closed, edits the server doesn't have are lost. The browser's question is the last warning.

## Tests (each written first, and seen to fail)

- **Persistence** (`persistence.test.ts`): a failed edit and later ones are all readable after a try, deletions included, also by another tab; a try that fails is followed by another; an edit that saves triggers one at once; an edit that fails during a try keeps `saveFailed`; nothing missing writes no row; none after a detach, and nothing written after a replacement.
- **Content manager** (`content-manager.live.test.ts`): a document left with unsaved edits, offline, stays open, and closes once the device or the server has them; opened again, it shows them; sign-out closes it.
- **Reset** (`reset-refused.test.ts`, live test): two tabs with unsaved edits both end up in the copy; a viewer's comment is in the notice; a device that stays full puts the reset off.
- **Leaving** (unit): the browser's question is there only while there are unsaved edits.
- **Banner** (React Testing Library): the new words, and that it goes.
- **Playwright**, Chromium: storage is limited through the browser's debugging protocol, as in 5.13. Offline, an edit fails to save; the person opens another document and comes back; with room again, and still offline, the banner goes and a second tab shows the edit, which it can only have from the device. 5.3b said a browser can't be made to fail a save reliably; 5.13 found a way.

## Changes to other documents

- **Editor live design:** the banner's words.
- **5.3b design:** its limits and the replaced rule point here.
- **Slice plan:** 5.16 done, and the note for the desktop app.

## Left to the builder

Names, how listeners hear that saving works again, and how a document is found to have nothing missing.
