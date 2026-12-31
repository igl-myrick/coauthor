# Losing write access while offline (task 5.3): design

Status: approved by the maintainer · 2026-12-24 · corrected in place the same day where the build differs

**(call)** marks a decision the author made, not the maintainer. "The spec" means `2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`.

## Why

Someone edits offline while their role is lowered. The server will never take those edits. Today nothing says so: the document keeps showing them, they stay "waiting" forever, and they land after all if the role is raised again. The spec (§2) says the opposite must happen. 5.2's count of waiting changes also needs this first, or it could never reach zero.

## Goals

- Edits the server refuses never stay in the document, and never land later.
- The person is told, and can save content edits as a new document when copying is allowed.
- It works for open and closed documents, in every tab, for content and for comments.
- Nothing is thrown away on a wrong guess, or by a lost connection or a crash halfway.

## Non-goals

- The "You no longer have access" page: its own branch. It gets no "Save a copy", because the spec discards a revoked person's edits and `authorize_copy` refuses them.
- Keeping refused comments. Copies leave comments out (spec §2).
- Showing which words were refused, or merging them back.
- 5.2's sync status and 5.9's overlapping edits.

## Anti-goals

- Resetting a document whose edits the server would still take: an outdated app, a document in Trash, or an owner.
- An empty or half-loaded document after a reset.
- A notice about nothing, such as a word typed and then undone.

## Constraints

- No Postgres migration, dependency or document schema change.
- One **new Dexie version** (`version(4)`), for a local table. Old tabs are shut out by 5.10.
- A document's live content is only stored through the `packages/editor` persistence interface. A set-aside copy is a finished snapshot that no `Y.Doc` is attached to, so it is stored as bytes in its own table **(call)**. `packages/editor` encodes and decodes it; saving it goes through `createDocument`, like any copy.

## Approaches (maintainer, 2026-12-24)

**Until the person chooses:** the edits are **set aside** and the document resets at once. Rejected: leaving them in the document with a banner, where they would land if the role were raised first.

| How they are set aside             | Trade-off                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| **1. As a finished copy (chosen)** | Small, and without edit history, like any copy. Needs a table, and sign-out must count it.      |
| 2. As raw content                  | Keeps the history, but is larger, holds deleted text, and saving would drop the history anyway. |
| 3. As a real document at once      | No table. But it creates and uploads documents nobody asked for, and the spec says to offer.    |

## 1. When edits count as refused

For each of the two docs separately, all of these must hold:

1. The server connected it **read-only** and has answered since.
2. That answer **lacks something** in the local doc (`serverHasAll()` is false).
3. The **role on this device** is too low for that doc: viewer or commenter for content, viewer for comments. An open document asks for a sync when the server's answer is lower than the local role, so this follows shortly. For a closed one the role comes with the regular sync, within about 30 seconds.
4. The document isn't in Trash.
5. For content, the app isn't outdated and can read the content in full. Otherwise the edits wait until the app is updated, since a copy would lose parts.

Condition 3 is what makes this safe: an outdated app and an owner's document in Trash are read-only too, but their edits are still wanted. It also means every tab's editor is already locked when a reset starts, because tabs share the role.

**What the server lacks came from the person**, or from their editor while they could still edit. Editors add links and a paragraph at the end by themselves; a read-only one doesn't (`ReadOnlyContent` in `packages/editor`), or a viewer who typed nothing would be told their changes weren't saved. One rare gap is left: someone demoted with the document open had typed in the same empty line as someone else, whose text arrives afterwards. The Yjs binding may join the two, which gives one notice about nothing.

Someone demoted while connected, who then reopens the document offline and edits before the new role arrives, is covered: the edits are found at the next connection.

**Limit:** if the role is lowered and raised again before the device ever connects, the server takes the edits. Neither side can know they were made in between.

## 2. The reset

In this order:

1. **Fetch the server's version** into a new, empty doc, over a read-only connection of its own without presence. Until it has answered in full, nothing changes. If it drops or takes over 60 seconds, the reset has failed (below).
2. **Compare.** Merge everything this device has, other tabs' saved edits included, with the server's version, and build the copy from that with `rebuildContent`. If it shows the same as the server's version, nothing visible was lost: reset without a notice **(call)**.
3. **Settle comment threads** (§4), after checking that the role still stands and no edit was made since step 1. If the swap then fails, they are put back.
4. **Swap in one transaction:** check that the user, the document and the lowered role still stand and that no new edit was saved since step 1 (else the reset has failed); record what was refused (§3); clear that doc's stored content and upload record; store the server's version, marked as received, so it doesn't count as waiting.
5. **Reopen** the doc in every tab.

If any step fails, for example because storage is full, the document stays as it was. An open one tries again after 30 seconds, and at the next connection; a closed one in the background upload's next round.

**Content and comments reset separately.** `clearPersistence` clears both, so the persistence interface gains `replaceContent`, which replaces one of them. `storedContent` reads what is saved, other tabs' edits included, and `contentStamp` tells whether the content was replaced, or edited on this device, since. Changes from the server don't count.

**Every tab must let go of its old doc.** A throwaway test on 2026-12-24 showed that after a delete and re-add in one transaction, `y-dexie` doesn't notice the deletion. A doc already open keeps the refused text and mixes it with the server's. Reopening in the same tab gets that same doc from `y-dexie`'s cache. So:

- a stored doc's row carries a mark that changes with each replacement **(call)**. Every attached doc watches it, and on a change it detaches, destroys `y-dexie`'s doc and tells its owner it was replaced;
- nothing such a doc still tries to save may reach the new content: a tab that hasn't heard of the replacement yet has its save refused in the save's own transaction, by a marker row in the updates table;
- the content manager then opens a new doc for the same screen, and the editor shows it. The old connection is closed first, and never sends.

**Two tabs** can find the same refusal. Only one resets, under a Web Lock for that document and doc **(call)**. The mark also tells the other that it is done, so there is one record, never two. Edits and comments that couldn't be saved on the device are saved before the reset, in every tab, and it waits while that fails ([5.3b](2026-12-30-refused-edits-small-fixes-design.md), [5.16](2026-12-30-save-again-design.md)).

**Closed documents:** the background upload already opens them and learns that a doc was refused. It then does the same reset while it has the document open. The uploader skips a refusal it has already seen, so a reset that failed must not be remembered as one: the next round tries again.

## 3. What is kept

A new table, `refusedEdits`: `id` (UUIDv7), `documentId` (indexed), `kind` (content or comments), `role` (the lowered role, for the message), `refusedAt`, and:

- for content, `copy`: the finished copy as an encoded Yjs update, or nothing if copying is off;
- for comments, how many of the person's own new comments were lost (0 when only other changes were, such as an edit or a resolve).

It is local to the device. A document can have several, if this happens more than once.

- **Copying off:** nothing is kept, only the notice. The local `allowCopies` decides, as fresh as the role.
- **Revoked, left or purged:** removed with the document (`removeDocumentLocally`), as the spec says.
- **Leaving warns first.** The spec (§2) has Leave warn about unsynced edits, but today a viewer is never warned. The confirmation now also warns, for any role, when a copy is set aside for the document.
- **In Trash:** kept. It shows again if the document is restored, and the "Moved to trash" page says so ([5.4a](2026-12-28-sign-out-set-aside-design.md)).
- **Signing out:** a kept copy counts as at risk. Waiting can't save it, so it doesn't hold up the sign-out. The dialog names these documents under their own line: `You have unsaved changes set aside from this document. Signing out loses them:` A notice without a copy doesn't count, unless it appeared during the sign-out. Documents in Trash have a line of their own (both [5.4a](2026-12-28-sign-out-set-aside-design.md)).

## 4. Comments on refused text

A demoted editor may still comment, so the server can accept a comment while refusing the text it is about. Everyone else would then see "Waiting for this text to sync" forever.

**An exception to ADR 0006 (maintainer, 2026-12-24).** The ADR says a thread's anchor is never rewritten. A reset may rewrite one: only the thread's author, only during a reset, only for letters the server refused.

Just before the content is swapped, the reset looks at the person's own threads that name letters the server lacks. It does so whenever the role on this device may still write comments, whether or not the comments are connected, since the change is saved here and uploads later. A viewer's threads aren't touched. If the swap fails, the anchors are put back as they were (`settleRefusedAnchors` returns what it changed, and `restoreAnchors` undoes it).

1. **Follow refused letters back.** Pressing Enter or making a heading rewrites text under new IDs, so a comment can name only refused letters while the original words are still there. The local doc's record of moves links the two, and goes with the reset. So each refused letter is replaced by the one the server has, where the record knows it, in order and within the 500-run limit.
2. **Keep** the letters the server already has.
3. **If none are left,** the thread must read as **detached**, under "Text no longer in the document" with its quote. An anchor can't be empty: `readThread` skips such a thread, in older apps too. So it names something every device already has that isn't text, such as the item of a paragraph **(call)**. `placeThread` finds no letters there and answers "detached". If the server's version is completely empty there is nothing to name, and the thread stays waiting: accepted as rare.

This is an ordinary change to the comments doc and uploads like any other.

**A comment being written during the reset** stays open with its text. When it is posted, letters the open content doesn't have are left out of its anchor (`anchorIn`), without following them back: the record of moves has gone with the reset. If none are left, it reads as detached, as in step 3.

## 5. On screen

Set-aside edits use 4.9's "Not saved": the row badge, the banner `Some of your changes weren't saved` with Details, and the dialog. No new places.

```
Changes not saved to "Q4 plan"                        ✕

• Couldn't save your offline changes to this document.
  Your role was changed to viewer.
  [Discard]  [Save as a new document]

• Couldn't save 2 comments.
  Your role was changed to viewer.

                                             [Dismiss]
```

- **Each set-aside copy has its own buttons**, since others may be listed beside it **(call)**. Dismiss shows only when there are other lines, and never removes a copy. With two or more copies, each also says when it was set aside: `Set aside Dec 24, 3:05 PM.`
- **Save as a new document** asks the server first (`authorize_copy`), like Make a copy. It then creates "Copy of {title}" and deletes the record in one transaction, and opens the new document. Its content is what the person last saw: their edits together with what others had changed.
  - Offline or signed out, it is disabled, with "You need to be online to save this" or "Sign in again to save this". In Trash too, for an owner: "You can't save this while the document is in Trash" (5.4a).
  - If the owner has turned copying off since, it says `The owner has turned off copying`. The copy stays until discarded.
- **Discard** asks first, in the danger tone: `Discard your changes to "{title}"?` `This can't be undone.`
- **Copying off:** `Couldn't save your offline changes to this document.` `Your role was changed to {role}. The owner has turned off copying, so your changes can't be saved as a new document.` Dismiss only.
- **The reason names the new role** (maintainer, 2026-12-24): `Your role was changed to {role}.`, for content and comments alike, and for a refused rename ([5.3b](2026-12-30-refused-edits-small-fixes-design.md)).
- **A screen reader hears** `Saving as a new document` when that starts ([5.3b](2026-12-30-refused-edits-small-fixes-design.md)).
- **Comments:** `Couldn't save 1 comment.` / `{n} comments.` / `Couldn't save your changes to comments.`
- **The open document** changes to the server's version, and a screen reader hears the banner. Keyboard focus that was in the page stays in the page.

All other wording is **(call)**.

## Tests (each written first, and seen to fail)

- **`packages/editor`:** replacing one doc leaves the other; an attached doc in this tab and in another detaches, and its later edits are not saved; reopening in the same tab shows only the server's version; the replacement isn't waiting; it rolls back with its transaction. On another device, a thread on refused text reads as detached, a partly refused one keeps its place, and one on text that was only split, joined or restyled returns to the original words.
- **`packages/sync`:** `version(4)` upgrades with content intact; records go with their document; a kept copy is at risk and a bare notice isn't; saving creates the document and deletes the record together or not at all.
- **`apps/web`, in-process server:** an editor made viewer or commenter, and a commenter made viewer, open and closed; a demotion while connected, then a reopen offline; the role raised after a reset lands nothing; **no reset** for an outdated app, an owner's document in Trash, or before the role is pulled; typed and undone gives no notice; a connection lost during the fetch, or a failed write, changes nothing; two tabs give one record.
- **React Testing Library:** the dialog in each state above, at phone width too; the sign-out dialog's new line; the Leave warning for a viewer with a copy set aside.
- **Playwright (spec §10):** a downgraded editor's offline edits never land, and are offered as a copy only when copying is on; the saved copy holds them. Run at least 10 times alongside others.

## Changes to other documents

- **The spec:** §2 "Losing write access while offline" (set aside, then reset at once), §5 (the table, and sign-out).
- **ADR 0006 and the comments design:** the exception in §4.
- **`CLAUDE.md`:** the new persistence functions in the interface list, and where set-aside copies are stored.
- **Managing collaborators design:** the Leave warning.
- **Design system §5:** "Access lost" loses "Save a copy"; the "Not saved" row gains this case.
- **Slice plan:** 5.3 links here; the lost-access page becomes its own row, **5.3a**.
- **`GLOSSARY.md`:** adds **Set-aside edits**: edits the server refused, kept on this device outside the document until saved or discarded.
- **Rejected changes, background upload and sign-out designs:** a pointer here.

## Left to the builder

Names, file layout, how the content manager hands a screen its new doc, how the watch on the mark is built, and the order of the work.

## Maintainer actions

None after merging: nothing to push. `version(4)` is a one-way upgrade of each device's local database.
