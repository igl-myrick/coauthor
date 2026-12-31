# Trash (task 4.8): design

Status: approved by the maintainer · 2026-12-16 · builder check done 2026-12-16

This is task 4.8 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It adds to the document lists (4.7, `docs/superpowers/specs/2026-12-15-lists-design.md`) and the document screen (2.3, 4.3), within the design system (`docs/superpowers/specs/2026-12-07-design-system-design.md`). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

An owner can't get rid of a document today: they can only archive it, which hides it from them and nobody else. This task lets them move it to Trash, change their mind, or delete it forever. Anyone else who had the document open sees what happened to it and who did it, instead of a document that has stopped working.

Trashing, restoring and purging already work in the database, the collaboration server and `packages/sync` (`trashDocument`, `restoreDocument`, `purgeDocument`). This task is the interface to them.

## Goals

- Move to trash in the row menu, for owners, with a confirmation.
- A Trash list, with Restore and Delete forever.
- A trashed document opens read-only for its owner, with a banner and Restore.
- "Moved to trash by {name}" for everyone else who has it open, or opens it.
- The app says that Trash is emptied after 30 days. Nothing says so today.
- All of it works offline, and on phones.

## Non-goals

- The document header's "⋯" menu (design system §4.4). Move to trash is in lists only (maintainer, 2026-12-16).
- Emptying the whole Trash at once, bulk actions, and an undo toast (toasts come in 5.5).
- Showing a rejected trash, restore or purge (4.9).
- Uploading edits of a document that isn't open (5.8).
- The access-lost page (5.3a). It can reuse the full-page component built here.

## Anti-goals

- Losing a collaborator's unsynced edits when the owner restores (spec §2).
- Deleting forever without a clear warning.
- Telling an owner they can only view their own document.

## Constraints

- No migration, no dependency, no content schema change, no new Dexie version, and no change to `packages/sync` or the collaboration server.
- UI code writes only through the `packages/sync` functions above.
- ply only, per `PLY.md`.

## Approaches

### Where Move to trash is (maintainer, 2026-12-16: A)

|               | Approach                              | Trade-off                                                                                            |
| ------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **A. Chosen** | **In lists only.**                    | Smaller, and matches Star and Archive. To trash the document you are reading, you go back to a list. |
| B. Rejected   | **In lists and the document header.** | Reachable while reading, but adds the header's "⋯" menu for one action.                              |

### How an open document becomes the "Moved to trash" page (maintainer, 2026-12-16: 1)

The server closes a collaborator's connection at once when a document is trashed. The local row that says so comes with the next pull, up to 30 seconds later.

|               | Approach                                                                      | Trade-off                                                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Chosen** | **Sync as soon as the server refuses, and show the page from the local row.** | One source decides what shows, so a restore undoes it the same way. Until the pull lands, the collaborator sees today's read-only "This document is in Trash" banner. |
| 2. Rejected   | **Show the page from the server's refusal.**                                  | Instant, but the refusal and the row can disagree, and after a restore the page could stay until the document is reopened.                                            |

### How the Trash list is built

4.7 settled this: Trash is another entry in the table of lists, with its own row menu.

## Design

### The Trash list

```
Trash                                        [Search]
Documents in Trash are deleted forever after 30 days.

    Name              Owner   Trashed
 ☰  Old roadmap       You     Dec 14     ⋯
 ☰  Draft notes       You     Dec 2      ⋯
```

- Route `/trash`, title "Trash". It is the last link in the rail, after Archived, with the `trash-2` icon.
- It holds trashed, not purged documents that the user owns, archived ones included. Every other list still holds only live documents, and an archived document in Trash doesn't count toward All documents' "All your documents are archived".
- Most recently trashed first (`deletedAt`), then by ID as in the other lists.
- The time column is labeled "Trashed" and formatted like the others.
- The 30-day line sits under the heading while the list has documents. **(call)**
- **Empty:** heading `Nothing in Trash`, line `Documents you move to Trash appear here for 30 days.` **(call)**
- Search, the star after a title, the collaborators column and the phone's "+" button work as in the other lists.
- Choosing a row opens the document read-only.

### Row menus

| Where                | Entries                                                                 |
| -------------------- | ----------------------------------------------------------------------- |
| Every list but Trash | As today, then Move to trash for the owner, last and in the danger tone |
| Trash                | Restore, Delete forever (danger tone)                                   |

Restoring happens at once. The other two open the existing `ConfirmDialog` **(Move to trash always confirms: maintainer, 2026-12-16)**:

|        | Move to trash                                                                                                                                                                               | Delete forever                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Title  | `Move "{title}" to Trash?`                                                                                                                                                                  | `Delete "{title}" forever?`                                               |
| Body   | `You can restore it within 30 days. After that, it's deleted forever.` If it has other collaborators, first: `People you've shared it with won't be able to open it unless you restore it.` | `It will be deleted for everyone, on every device. This can't be undone.` |
| Button | `Move to trash`, primary tone                                                                                                                                                               | `Delete forever`, danger tone                                             |

- The wording and tones are **(call)**.
- "Other collaborators" means what the row's avatars show. Pending invites and share links don't count. **(call)**
- If the document stops being one the action applies to while its dialog is open (a pull trashes, restores, purges or transfers it), the dialog closes without acting, as the share dialog's confirmations do.

### What happens after choosing

As in 4.7: the write goes to Dexie, the live list updates, and focus moves by 4.7's rules when the row leaves. All three actions take the row out of its list. Canceling a dialog returns focus to the row's "⋯".

| Action         | A screen reader hears       | If the write fails                             |
| -------------- | --------------------------- | ---------------------------------------------- |
| Move to trash  | `Moved "{title}" to Trash`  | `Couldn't move "{title}" to Trash. Try again.` |
| Restore        | `Restored "{title}"`        | `Couldn't restore "{title}". Try again.`       |
| Delete forever | `Deleted "{title}" forever` | `Couldn't delete "{title}". Try again.`        |

**Delete forever closes the document's content first**, with the content manager's `discard`, then calls `purgeDocument`. A document the user just left can stay open in the background for up to 30 seconds while it sends its last edits, and its content must not be attached while it is being cleared. Leave does the same (`leaveAndGo`).

A restored document returns to the lists it was in, with its star and archive kept (spec §2).

### The owner's read-only view

- The banner says `This document is in Trash` and has a Restore button. It replaces today's bare read-only screen.
- Title and content are read-only, the toolbar and Share are hidden, and text can be selected and copied. Opening it doesn't change Recent. All of this works today.
- The banner comes after "not saved" and "outdated app". Restore works in an outdated app too, because it changes only metadata. **(call)**
- Restore keeps the user on the page. The banner goes, and the document becomes editable: at once when offline, otherwise once the server has the restore and lets this connection write again.
- Focus moves from the removed button to the document area, and a screen reader hears `Restored "{title}"`. **(call)**
- If the write fails, the banner stays and an alert says `Couldn't restore "{title}". Try again.`

**Between the local row and the server.** The two briefly disagree in both directions, and today an owner would then see "You can view this document", which is wrong:

- The owner restores: the row is live, but the connection is still read-only.
- The owner trashes it on another device: the connection becomes read-only, but the row is still live.

So an owner never sees the viewer banner. While the connection is read-only the content stays read-only with no banner, and when the server makes an owner's connection read-only, the app syncs at once, so the Trash banner follows. This doesn't apply when the app is outdated, which has its own banner. **(call)**

### The page for everyone else

```
            (trash icon)
     Moved to trash by Ana Silva
 "Old roadmap" is in Trash. Only its owner
            can restore it.
         Back to documents
```

- It replaces the document for anyone but the owner, whether they had it open or came by its URL. It replaces today's "This document is in Trash." line.
- The name is the profile in `deletedBy`. If this device doesn't have that profile, or it is a deleted account, the heading is `This document is in Trash`. Nothing shows until the profile has been looked up, so the heading doesn't change under the reader.
- "Back to documents" links to All documents.
- The page is its own component that takes an icon, a heading, a line and an action, so 5.3a can reuse it. On phones the document header keeps its menu button.
- When the page appears, focus moves to its heading, unless it is already somewhere else, such as the rail. So a screen reader hears what happened. **(call)**
- The collaborator's local content stays on the device (spec §2). Edits that hadn't reached the server upload when they next open the restored document. If the owner deletes it forever while this page shows, the [lost-access page](2026-12-30-lost-access-page-design.md) replaces it (5.3a).

**Timing.** When the content connection is refused, or closed, with `trashed`, the document screen calls `syncNow` once. The pull brings the trashed row and the route shows the page. If that sync fails, the read-only banner stays until a later one succeeds.

After a restore, the next pull (at most 30 seconds while online, or when the window gets focus) brings the live row, and the document opens again with a fresh connection.

**Accepted gap (call):** if the owner restores before the collaborator's device has synced the trash, the row never shows as trashed, and a refused connection isn't retried, so the banner stays until they reopen the document. While online that takes a trash and restore within moments. It can also happen if the collaborator goes offline right after the refusal and the owner restores before they are back.

## Offline and sync

- Every action here is a local write that syncs later.
- Edits typed just before trashing may not have reached the server, which refuses them from then on. They stay on that device and upload once the document is restored and opened there.
- If a document is purged on the server while a device is offline, the device drops it at its next sync, along with any restore still waiting.

## Testing

- **Query (Vitest, `fake-indexeddb`):** Trash holds only the owner's trashed documents, archived ones included, newest first; not live, purged or other people's. The other lists and the archived empty state still ignore trashed documents.
- **Lists (React Testing Library):** row menus by list and role; both dialogs' words, with and without collaborators; Cancel; a dialog that closes when its document changes; announcements, failures and focus for each action; Delete forever closes the content before purging; the 30-day line and the empty state; the rail link; the phone layout.
- **Document screen:** the owner's banner and its order with the others; Restore, its failure and its focus; no viewer banner for an owner while the server is read-only, and one sync when it becomes so; a `trashed` refusal syncs once and keeps the banner until the row changes.
- **The page:** with a known, missing and deleted profile; by URL and while open; back to the document when the row is restored; at a phone width.
- **Playwright, two users:** Ana shares a document with Ben, who opens it. Ana trashes it, and Ben sees "Moved to trash by" with Ana's name. Ana opens it from Trash, can't edit it, and restores it. Ben gets it back and both can edit. Ana trashes it again and deletes it forever, and it is gone for both. Separately, trashing and restoring while offline survives going back online.

## Left to the builder

- File, type and function names, and how the confirmations are wired into the row actions.
- The full page's spacing and icon size, from theme variables.
- Existing tests that assert today's trashed screens change with this design.

## Maintainer actions

None: no migration, no dependency, no schema change.
