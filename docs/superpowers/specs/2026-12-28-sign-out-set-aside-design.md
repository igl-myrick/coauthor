# Sign-out and edits set aside (task 5.4a)

Status: waiting for the maintainer's approval · 2026-12-28

**(call)** marks a decision the author made, not the maintainer. Builds on the [sign-out design](2026-12-24-sign-out-unsynced-design.md) and the [refused edits design](2026-12-24-refused-edits-design.md).

## Why

When the server refuses someone's offline edits, a copy is set aside for them to save or discard, and signing out warns about it. Three gaps are left:

1. If the document is in Trash, they are warned but can't reach the copy, and nothing says why.
2. If edits are set aside while the sign-out question is open, in a document it already names, they are cleared without asking again.
3. If edits are refused during the sign-out and nothing could be kept, signing out finishes as if everything had uploaded.

## Goals

- Someone about to lose edits knows it, and knows whether they can still save them.
- Signing out never clears set-aside edits the person wasn't told about.

## Non-goals

- Saving set-aside edits while the document is in Trash.
- Showing older notices again at sign-out. They were on the document all along.
- Keeping set-aside edits after the document is deleted forever.

## Anti-goals

- Holding up a sign-out for something the person already saw.

## Approaches for Trash (maintainer picked A, 2026-12-28)

|                              | How                                                               | Trade-off                                                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Explain only (chosen)** | Say why the edits can't be saved, and that they are kept for now. | No server change. The edits are lost if the owner never restores the document.                                                                                 |
| B. Allow saving from Trash   | Save and Discard on the "Moved to trash" page.                    | Nobody loses work, but a copy holds the document's whole text, which its owner withdrew. Changes the spec (§7.3: no copying from Trash) and needs a migration. |

## 1. A document in Trash

**The "Moved to trash" page** gets one more line when a copy is set aside for the document:

> **Moved to trash by Ana Silva**
>
> "Q4 plan" is in Trash. Only its owner can restore it.
>
> You have unsaved changes to it on this device. If it's restored, you can save them as a new document.

**The sign-out question** lists these documents in a part of their own, after the other set-aside edits:

> **You have unsaved changes set aside from this document. It's in Trash, so you can only save them if it's restored. Signing out loses them:**
>
> - Q4 plan

`documentsAtRisk` says which documents are in Trash.

**An owner** can have set-aside edits too, if they became the owner after the edits were refused. They can open the document from Trash, where "Save as a new document" would fail and blame copying being off. It is disabled there instead, with `You can't save this while the document is in Trash` **(call)**. Discard still works.

Trash hides a document from everyone but its owner, so others see the page only if they had the document open or follow a link to it. For most, the sign-out question is the first they hear of it.

## 2. Edits set aside while the question is open

Confirming now says, for each document, whether the question showed set-aside edits. If the clear finds set-aside edits in a document that was shown without them, it clears nothing and the question shows again with the new list. The person can then cancel, and save them as a new document.

New edits in a document already named still don't ask again, as decided in 5.4.

## 3. Edits refused during the sign-out, with nothing kept

Pressing Sign out notes which notices without a copy exist. If a new one appears before the device is cleared, the question shows, or shows again, with one more part:

> **Your changes to this document couldn't be saved, because your role was changed:**
>
> - Q4 plan

- It covers both cases that keep nothing: copying is off, or only comments were refused.
- It names no role, unlike the "Not saved" notice: several documents can have different ones **(call)**.
- When it is the only part, there is nothing left to lose. The button then says `Sign out`, in the primary tone **(call)**.
- Cancel keeps everything. The notice stays on the document, as today.
- It doesn't count when another account signs in on the device, which has no question to show it in.

## On screen

The question now has up to six parts, each shown only when it applies, in this order: documents only on this device; changes that may not have uploaded; set-aside edits; set-aside edits in Trash; changes that couldn't be saved; documents left or deleted. Each has a singular and a plural form, and sorts and shortens its titles like the others.

## Tests (each written first, and seen to fail)

- **`packages/sync`:** a document in Trash is marked; the clear refuses set-aside edits that weren't shown, accepts them once shown, and still accepts a new edit in a named document; a new notice without a copy refuses the clear, one from before doesn't, and switching accounts ignores both.
- **`apps/web`:** the page's new line, only with a copy; Save disabled in Trash with its reason, and Discard working; each new part alone and all six together; the button and its tone when only the refused part shows; the question showing again in both cases.
- **Playwright (`sign-out.e2e.ts` or `refused-edits.e2e.ts`):** Ben's edits are set aside, Ana trashes the document, Ben sees the line on the page and the part in the sign-out question. He cancels, Ana restores it, and he saves the edits as a new document. Run at least 10 times alongside others.

No migration, dependency, document schema or local database change.
