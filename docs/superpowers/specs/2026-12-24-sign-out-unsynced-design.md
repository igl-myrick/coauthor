# Sign-out with unsynced changes (task 5.4)

Status: approved by the maintainer · 2026-12-24

**(call)** marks a decision the author made, not the maintainer. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`.

## Why

Signing out clears the device. Today it is wrong in both directions:

- Any waiting title, sharing, star or archive change blocks it, and nothing lets the user go ahead.
- Text and comments that haven't uploaded, and documents whose create was rejected, are cleared without a word.

Also, signing out just after another tab switched accounts clears the new account's data.

## Goals

- Signing out never loses work without naming the documents it may lose and asking.
- The user can always sign out, offline too.
- When everything uploads in time, nobody is asked anything.
- Signing out clears only the account being signed out.

## Non-goals

- Detecting edits the server refuses, or offering a copy of them (5.3). They count as at risk here.
- A sync status in the rail (5.2).
- Clearing without asking after an account is deleted (7.2).
- Making another tab upload sooner.

## Anti-goals

- Warning people who changed nothing often enough that they stop reading the warning.
- Clearing anything the user wasn't told about.

## Approaches (maintainer picked A, 2026-12-24)

|                                                  | How                                                                     | Trade-off                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **A. Wait, then ask (chosen)**                   | Sync and upload for up to 10 seconds, then ask about what is left.      | A short wait. When another tab does the background uploads, this one can't hurry it. |
| B. Ask at once, with a live list                 | The dialog opens immediately and documents drop off as they upload.     | No wait, but it often warns people who changed nothing.                              |
| C. Upload everything first, with an exact answer | The uploader and sync worker report each document's result across tabs. | Most accurate, but needs messaging between tabs and changes to 5.8.                  |

The dialog names documents rather than counting changes (maintainer, 2026-12-24): text and comments can't be counted as changes, and names let people judge what they would lose.

## What is at risk (`packages/sync`)

`documentsAtRisk(db)` returns each document once, with `documentId`, `title` (`null` when its row is gone), `onlyHere` and `rejected` (its create was rejected). A document is at risk when any of these holds:

- an outbox entry changes it, other than `userState.touch`;
- `waitingContent(db)` lists its content or its comments;
- it is open in this tab with edits that failed to save and that the server isn't known to have;
- its create was rejected (`isRejectedCreate`), even with no content.

`onlyHere` is true when the server isn't known to have the document (`version` 0 and `changeSeq` `null`), so signing out loses all of it.

Two cases with no row on the device don't count **(call, from planning)**: a document deleted forever before its create was ever sent, which simply disappears as the user wanted, and content without a row, which nobody can open.

**Set-aside edits count too (added with 5.3, [refused edits design](2026-12-24-refused-edits-design.md), §3).** A document with a kept copy of refused edits is at risk (`setAside`; `unsent` says whether anything else is). Waiting can't help it, so it doesn't hold up the sign-out, and the dialog names it in a part of its own: "You have unsaved changes set aside from this document. Signing out loses them:". A notice without a copy doesn't count, unless it appeared since Sign out was pressed. That case, and a document in Trash, came with 5.4a ([its design](2026-12-28-sign-out-set-aside-design.md)).

Entries in `rejectedChanges` don't count **(call)**: the server already refused those changes, so signing out loses only the notice.

**Reading it takes a fixed number of database requests** when nothing is waiting, however many documents are on the device (2026-12-24). In Playwright's WebKit on Windows every request, and every step of a cursor, takes about 15 ms, so reading row by row made the dialog take 6 seconds with 200 documents, and 18 once all had been opened there. Real Safari hasn't been measured. So tables are read whole and filtered in memory, and `waitingContent` looks closer only at documents that may have newer changes than their upload record. The document list reads the same way, since sign-out can queue behind it. Tests count the requests rather than the time.

## Clearing

- `clearLocalData(db, userId, { agreed })` replaces `discardUnsynced`. `agreed` lists the documents the user was shown and confirmed, and whether each was shown with set-aside edits or with refused ones that couldn't be kept (5.4a, [its design](2026-12-28-sign-out-set-aside-design.md); before that it was a list of IDs, `discard`).
- In the clearing transaction it checks, in this order:
  1. **The account.** If the device belongs to another user, it throws `UserChangedError`. If it has no user, another tab already signed out, and the clear goes ahead.
  2. **The documents.** If any document at risk isn't in `agreed`, or has set-aside or refused edits that weren't shown, it throws `UnsyncedChangesError`, which now carries the whole list instead of a count.
- Either error means nothing was cleared. `UserChangedError` is internal to the package today; it becomes an export, and `index.test.ts` changes with it.
- A new edit to a document already in `agreed` doesn't ask again **(call)**: the user accepted losing that document's changes.
- `bindUser` uses the same check for a switch, with no way to discard. No app code used that option.

## Signing out (`apps/web/src/auth`)

1. Read `documentsAtRisk`. If it is empty, go to step 4.
2. If the device is online and has a session, call `syncNow` and `uploadNow`, and watch `documentsAtRisk` until it is empty or 10 seconds pass **(call)**. The wait ends early when the device goes offline, the session ends, or only rejected creates are left, since waiting can't help those.
3. If documents are left, ask. Cancel changes nothing. Confirm goes on with the documents that were shown, and whether each was shown with set-aside or refused edits (5.4a).
4. Pause content, clear, close documents and end the Supabase session, as today.
   - `UnsyncedChangesError`: resume content and show the dialog with the new list.
   - `UserChangedError`: leave the Supabase session alone, since it is the new account's. Resume content for the device's current user, and re-run the route guards so the tab shows that account.
   - Anything else: resume, and show "Couldn't sign out. Try again.", as today.

`uploadNow` skips a document whose create hasn't synced, so it is called again each time one gets its create through during the wait. Otherwise a closed new document would wait for the next 30-second round.

Syncing carries on during the wait and while the dialog is open; only step 4 pauses it. The user can keep working during the wait, and anything they change counts. If the screen that started it goes away before step 4, the sign-out stops **(call)**.

10 seconds covers an open document, which asks the server what it has 3 seconds after its last change. `uploadNow` does nothing in a tab without the upload lock, so there a closed document can still be listed.

`uploadNow` joins `syncNow` in the router context. Both places that sign out, the account menu and "Sign out and use another account" on the share page, get all of this from `useSignOut`.

### Known limits

The branch review (2026-12-24) found two: someone else typing kept an open document at risk, and an edit that failed to save on the device wasn't counted. The [open documents design](2026-12-24-open-documents-at-risk-design.md) fixes both. What remains:

- **An edit that failed to save in another tab** isn't counted. That tab's banner has warned about it by then.
- **Rows that `y-dexie` merges in the instant between the last check and the clear** can still bring up the dialog. Nothing is lost.

## On screen

**While waiting:** the Sign out control is disabled and a `role="status"` line says "Signing out…". It shows only once the wait has started, so an instant sign-out doesn't flash it.

**The dialog** is the existing `ConfirmDialog`, tone `danger`, with focus on Cancel:

> **Sign out?**
>
> **These documents are only on this device. Signing out deletes them for good:**
>
> - Budget 2027
> - Meeting notes
>
> **Changes to these documents may not have uploaded. Signing out loses those changes:**
>
> - Trip plan
>
> **You have unsaved changes set aside from this document. Signing out loses them:**
>
> - Q4 plan
>
> You left or deleted 1 document forever, but that hasn't synced yet. If you sign out now, it may come back.
>
> [Cancel] [Sign out anyway]

- One dialog with up to six parts (two came with 5.4a), each shown only when it applies. Whole documents come first and in their own part, since losing one is worse than losing its latest changes (maintainer asked for this to be clearer, 2026-12-24).
- The title is always "Sign out?" (maintainer, 2026-12-24, from the screenshots): the parts say what would be lost, and the button says "Sign out anyway".
- The first part lists the documents with `onlyHere`: new ones that haven't synced, and ones whose create the server rejected.
- The second says "may not have uploaded" because it can include documents in Trash that were never checked, and changes the server refused.
- The third lists the documents with set-aside edits (added with 5.3). One that also has changes that may not have uploaded is in both lists.
- Titles go through `displayTitle` and are sorted by title. In each part, after five the rest become "and 3 more" **(call)**.
- Leaving or deleting forever removes the title from the device at once, so the last part is a count **(call)**. "May", because a document made and deleted offline might never have reached the server.
- Each part has a singular form, such as "This document is only on this device. Signing out deletes it for good:".

**Another account signing in** on this device is still undone while the first account has documents at risk. The message counts documents and doesn't name them, since a different person may be reading **(call)**: "The other account wasn't signed in: 2 documents from the account already on this device may have unsaved changes. Sign out of that account first." (Reworded with 5.3, since set-aside edits count too.)

## Tests

- **`packages/sync`:** each kind of risk alone (outbox entry, content, comments, rejected create with and without content); one document at risk in several ways is listed once; opens and `rejectedChanges` don't count; a left and a purged document have no title; `onlyHere`. Clearing refuses a document missing from `agreed`, accepts a full list, and clears nothing on either error. Another account's data survives; a device with no user clears. `bindUser` refuses for waiting content.
- **`apps/web`, session and hook:** nothing at risk signs out with no wait; changes that upload during the wait sign out without asking; offline and without a session ask at once; the wait ends at the limit, and early when only rejected creates remain; a document that becomes at risk after confirming asks again; another account's session isn't ended; leaving the screen stops it. Timers are faked, not waited for.
- **`apps/web`, components:** each part alone and all three together; the wording for one, several and more than five; Cancel keeps everything and returns focus; the account menu and the share page both show the dialog. Existing tests that expect "You can sign out once it has" change.
- **Playwright (`sign-out.e2e.ts`):** edit offline, sign out, see the document named, cancel and find the text still there, then confirm and land on sign-in. Edit online and sign out at once: no dialog, and the text is there after signing in again. Run at least 10 times alongside others.

## Changes to other documents

- **Spec §5:** the sign-out rule names documents, includes content, comments and rejected creates, and points here.
- **Slice plan:** 5.4 links this design and is marked done when it is.
- **Design system:** the dialog's row points here.

## Left to the builder

Names, file layout, how the hook represents its steps, and CSS for the list (from `PLY.md`).

## Maintainer actions

None: no migration, dependency, Dexie version or document schema change.
