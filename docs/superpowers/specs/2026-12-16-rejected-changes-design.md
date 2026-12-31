# Rejected changes (task 4.9): design

Status: approved by the maintainer · 2026-12-16 · builder check answered 2026-12-16

This is task 4.9 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It changes how the sync worker records a change the server rejects (`docs/superpowers/specs/2026-12-07-sync-worker-design.md`) and adds the interface that shows it, within the design system (`docs/superpowers/specs/2026-12-07-design-system-design.md`). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

The app accepts every change at once and syncs it later, so the server can reject something the user already saw happen: a rename by someone who is now a viewer, a share of a document trashed on another device. The spec promises that this never passes silently. Today it mostly does: only the share dialog says "Not saved", without saying why, and nothing can clear it.

After this task the user sees that a change wasn't saved, **which change** it was and why (maintainer, 2026-12-16), and can dismiss it. A new document the server rejected can be retried or discarded.

## Goals

- Every rejected change the user made is shown until they dismiss it, or until its document leaves the device.
- The message names the change and the reason.
- Rows show what the server has. A rejected change leaves nothing half-applied.
- Retry and Discard for a rejected create, without losing its content.
- It works on phones and with a screen reader.

## Non-goals

- Trying a rejected change again, other than a create. The user repeats it themselves if they still can.
- Content edits the server refused, and saving a copy of them (5.3). Built since, in this badge, banner and dialog: see the [refused edits design](2026-12-24-refused-edits-design.md), §5.
- Telling a user that they lost access to a document (5.3a). Its rejected changes go with it.
- The rail's sync status and its count of waiting changes (5.2), and toasts (5.5).
- A list of every rejected change across documents.

## Anti-goals

- A rejected change that disappears without a word.
- A notice about something the user didn't do, or that turned out as they wanted.
- Discarding a document that has reached the server.

## Constraints

- No Postgres migration, no dependency, no content schema change.
- A **new Dexie version** (`version(2)`), since the device gains a table (`CLAUDE.md`, "Schema changes touch three places"; nothing changes in Postgres or the shared types).
- UI code writes only through `packages/sync`.
- ply only, per `PLY.md`.

## Approaches

### What the message says (maintainer, 2026-12-16: name the change)

|            | Approach             | Trade-off                                                                                       |
| ---------- | -------------------- | ----------------------------------------------------------------------------------------------- |
| **Chosen** | **Name the change.** | The user knows what was lost. The device must remember which change was rejected, not only why. |
| Rejected   | **The reason only.** | Less work, but after a long offline session the user would have to guess what didn't save.      |

### Where a rejected change is kept (maintainer, 2026-12-16: 2)

|               | Approach                                        | Trade-off                                                                                                                                                                                     |
| ------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Rejected   | **On the row it affected**, as the spec had it. | No new table. But a rejected share with someone new has no server row to mark, so a made-up row must be kept and protected from every later sync, and the list must look in three tables.     |
| **2. Chosen** | **In its own local table**, by document.        | Rows go straight back to the server's values, several rejections on one document all show, and none can vanish for lack of a row. It changes spec §6.3 and reworks tested push and pull code. |
| 3. Rejected   | **Only say it when it happens.**                | No storage, but sync often runs in the background, so people would miss it.                                                                                                                   |

## Design: the sync layer

### The table

`version(2)` of the local database adds `rejectedChanges`, keyed by `mutationId` and indexed by `documentId`. A record holds the rejected entry's `mutationId`, `op` and `payload`, the `documentId`, the server's `reason`, and `changedAt`, when the user made the change (the entry's `createdAt`). The payload is what lets the message say "to 'Q4 plan'" or "the editor role".

It is local only. Sign-out clears it without an edit, because `clearLocalData` clears every table.

**Upgrade:** rows marked `conflict` by the current version don't say which change was rejected, and nothing has ever cleared them. The upgrade sets them to `synced`, except a rejected create (below), which stays `conflict`, and its owner grant, which becomes `pending` (below). It also deletes the `restoreConflicts` key. **(call)**

**Old tabs.** This is the app's first Dexie upgrade, and Dexie doesn't shut out a tab still running the old version: it reopens the upgraded database there. Until that tab is reloaded, it may be the one that syncs, and it marks rejected changes the old way, so those get no notice. That is accepted while hosted data is throwaway. It can do no harm, because the test for a rejected create below doesn't trust `conflict` alone, and a `conflict` left on any other document is ignored and goes with its next write. **(call)** Shutting old tabs out properly is left to 5.8, which adds the next version.

### `conflict` now means one thing

`syncState: 'conflict'` is used only for a **document whose create was rejected**, with `conflictReason`. Grants and state rows are never in `conflict`. That create is the one rejection not in the table: the document row is its record.

**A rejected create** is a document with `syncState: 'conflict'` **and `version` 0**. Local creates start at version 0 and server rows at 1, so version 0 means the server has never returned the document. Today's test, a null `changeSeq`, isn't enough: the row returned by an applied change has none until the next pull. Push, pull, reset, Retry, Discard and the interface all use this one test.

The owner grant of such a document is `pending`, which is true: the server doesn't have it. **(call)**

### What a rejection does

When a result is `rejected`, in the transaction that applies it:

1. The row goes to the server's value, by today's rules for protected, stale and missing rows, but as `synced` rather than `conflict`.
2. The change is recorded, unless one of the exceptions below applies.

So a pulled or pushed row no longer has a `conflict` to preserve, and a rejected role change leaves the person a collaborator, with their avatar and controls.

**Not recorded (call):**

| Rejected change                                                          | Why                                                                                            |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `userState.touch`, any reason                                            | The user only opened a document.                                                               |
| `document.trash`, `trashed`                                              | It is in Trash, as they wanted.                                                                |
| `grant.revoke`, when the returned grant is missing or revoked            | That person has no access, as they wanted.                                                     |
| `grant.set` or a transfer, when the returned grant already has that role | Another device had already done it.                                                            |
| Any change whose document is removed from the device by the same result  | The user lost access or it was purged (spec §2), so there is nothing left to attach it to.     |
| `document.*` or `userState.*`, `not_found`, while `version` is 0         | The server never had the document. The rejected create covers it, and its values stay (below). |
| Any change but a purge or leave, when the document isn't on this device  | Discarded or removed while the change was being sent.                                          |

**Removing a document from the device** (`removeDocumentLocally`) deletes its rejected changes too.

**A rejected purge or leave** is recorded at once, though the document isn't on the device yet. The cursor still drops to 0, so the next full pull brings the document back. This replaces `restoreConflicts`. When a full pull that skipped nothing ends, rejected changes whose document isn't on the device are deleted, as `restoreConflicts` entries are dropped today. Those on a rejected create stay, since that document is still here.

**A rejected transfer** still drops the cursor to 0, which brings back the user's own grant.

### A rejected create

The document stays on the device with its content, as today. What else the user did to it:

- **Title, allow copies, star, archive, last opened:** the local values stay, and Retry sends them. This settles the note from 4.7.
- **Trash:** undone when the create is rejected, so the document stays in the lists where it can be retried or discarded. **(call)**
- **Shares and transfers** queued before the rejection are rejected too. They are recorded and undone, and after any rejected transfer the user's own grant is `owner` again. The user shares again after Retry. **(call)**
- `conflictReason` stays the create's. A later `not_found` doesn't replace it.

**Retry** (a new `packages/sync` function), in one transaction:

1. Does nothing unless the document is a rejected create. Another tab may have retried it.
2. Removes the document's unsent `document.*` and `userState.*` entries, which the local rows already include.
3. Sets the document and its owner grant to `pending`.
4. Queues `document.create` with the same document and grant IDs, a new `mutationId`, and the current title and allow-copies. Then, when the state row has them, `userState.set` for star and archive with their stored times, and `userState.touch` for last opened.

The worker sends it as it sends any local write. If the server rejects it again, the document is `conflict` again. A create is only ever rejected as `invalid`, which the app should never cause, so this path is a safety net and gets no backoff or retry limit.

**Discard** (a new `packages/sync` function), in one transaction: does nothing unless the document is a rejected create, then removes it as `removeDocumentLocally` does, with all its outbox entries. It queues nothing. The UI checks that the document is still a rejected create, closes its content with the content manager's `discard`, then calls it, as Delete forever does. From the open document it goes to All documents first, as Leave does (`leaveAndGo`), so the editor is gone before its content closes.

**Dismiss** (a new `packages/sync` function) deletes the given rejected changes by `mutationId`.

## Design: the interface

### Where it shows

- **List rows**, in every list: a `Not saved` badge with the `triangle-alert` icon, in the danger color. It is a button, named `Not saved: "{title}"`, above the row's link.
- **The open document:** a banner with a **Details** button. It comes after "not saved on this device" and "outdated app", and before the others, which still show.
  - Rejected changes: `Some of your changes weren't saved`
  - Rejected create: `This document is only on this device` (one banner, even if it has rejected changes too)
- **The share dialog** no longer says `Not saved`: its rows show who has access. Someone whose share was rejected goes back to having an `Add` button.

The "Moved to trash by" page shows nothing about rejected changes. If the document is restored, they show then.

Both open the same dialog. The wording throughout is **(call)**.

### The dialog

```
Changes not saved to "Q4 plan"                     ✕

• Couldn't rename this document to "Q4 plan, final".
  Your role was changed to viewer.

• Couldn't give Ben Ito the commenter role.
  Only the owner can do that.

                                          [Dismiss]
```

- Oldest first. Changes whose words are the same show once: starring and unstarring offline queues an entry each time.
- **Dismiss** clears every change the dialog shows, and closes it. One that arrives in between isn't cleared.
- Escape, ✕ and a click on the backdrop close it without dismissing.
- It closes by itself when nothing is left to show (dismissed in another tab, or the document left the device).
- Focus returns to what opened it, or, when that is gone, to the list's heading or the document area. After Dismiss a screen reader hears `Dismissed`.
- If a write fails, it stays open with an alert: `Couldn't dismiss this. Try again.`

For a rejected create:

```
"Q4 plan" isn't saved to the server                ✕

The server didn't accept this new document, so it's
only on this device and nobody else can open it.

                                 [Discard]  [Retry]
```

- Rejected shares on it are listed under the text, in the same form. Retry leaves them, so the badge stays until they are dismissed, and the dialog then offers Dismiss.
- **Retry** closes the dialog. A screen reader hears `Trying again`. Offline, it is sent when the device is back online.
- **Discard** is in the danger tone and opens the existing `ConfirmDialog`: title `Discard "{title}"?`, body `It's only on this device, so this deletes it and everything in it. This can't be undone.`, button `Discard`. From the open document, the app goes to All documents first. In a list, focus moves by 4.7's rules. A screen reader hears `Discarded "{title}"`.
- If the create succeeded while the confirmation was open, the confirmation and the dialog close without acting.
- A failed Retry stays in the dialog: `Couldn't retry this. Try again.` A failed Discard from a list shows where other row actions' failures do: `Couldn't discard "{title}". Try again.` From the open document it is only logged, as a failed Leave is, and the document is still listed with its badge. 5.5's toast covers both. **(call)**

### While a document's create is rejected

- **Hidden:** Share (header and row menu), Star, Archive and Move to trash. The server would reject each one. An open share dialog closes.
- **Still works:** opening, renaming and editing it. A rename stays on the device until Retry.
- The status line says `Not syncing · changes saved on this device`, not `Syncing…`, which would never end.

### Words

**The change:**

| Change                    | Words                                                               |
| ------------------------- | ------------------------------------------------------------------- |
| `document.update`, title  | `Couldn't rename this document to "{title}".`                       |
| `document.update`, copies | `Couldn't change whether others can copy this document.`            |
| `document.trash`          | `Couldn't move this document to Trash.`                             |
| `document.restore`        | `Couldn't restore this document.`                                   |
| `document.purge`          | `Couldn't delete this document forever.`                            |
| `grant.set`               | `Couldn't give {name} the {role} role.`                             |
| `grant.revoke`            | `Couldn't revoke {name}'s access.`                                  |
| `grant.transferOwnership` | `Couldn't make {name} the owner.`                                   |
| `grant.leave`             | `Couldn't leave this document.`                                     |
| `userState.set`           | `Couldn't star` / `unstar` / `archive` / `unarchive this document.` |

An update that set both fields is two lines. An empty title reads `Untitled document`.

`{name}` is the profile on this device. Someone newly added has none here, because the server sends profiles only for people the user shares something with, so they read `someone you added` (`Couldn't give someone you added the editor role.`). Storing the name with the change would keep a person's details on the device after the spec says they go (§6.4). **(call)** Anyone else without a profile is `Unknown user`.

**The reason:**

| Reason       | Words                                                                                                                                                                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forbidden`  | Rename ([5.3b](2026-12-30-refused-edits-small-fixes-design.md)): `Your role was changed to {role}.` for a viewer or commenter, otherwise `Your role didn't allow it at the time.` Star and archive: `You no longer have access to it.` Anything else: `Only the owner can do that.` |
| `trashed`    | `It was in Trash.`                                                                                                                                                                                                                                                                  |
| `owner_rule` | Leave: `You own it. Make someone else the owner first.` Role or revoke: `They own this document.` Anything else: `Its owner had already changed.`                                                                                                                                   |
| `invalid`    | Purge: `It was no longer in Trash.` Transfer: `They no longer had access.` Role: `Their account no longer exists.` Anything else: `The server didn't accept this change.`                                                                                                           |
| `not_found`  | `The server doesn't have this document.`                                                                                                                                                                                                                                            |
| `purged`     | `It was deleted forever.`                                                                                                                                                                                                                                                           |

## Documents changed with this one

- **The spec:** §5 (the table, and what `conflict` means) and §6.3 (client handling of results), approved by the maintainer 2026-12-16.
- **Sync worker design:** a note that this design replaces its `conflict` and `restoreConflicts` rules.
- **Design system §5:** the Conflict row.
- **`GLOSSARY.md`:** adds **Rejected change**.
- **Slice plan:** links this design from 4.9, and adds to 5.4 that the sign-out count must include rejected creates. They have no outbox entry, so signing out today clears their content without a warning.

## Testing

- **Push (Vitest, `fake-indexeddb`):** for each op, a rejection records the change and leaves the server's value as `synced`; each exception records nothing; two rejections on one document are both kept; a rejection on a protected row is recorded and the row keeps its local value; a re-sent result records once; a rejected share with someone new is recorded and leaves no grant.
- **Purge, leave, transfer:** the change is recorded, the document or grant returns with the next pull, and a full pull drops changes whose document didn't return.
- **Rejected create:** values kept, shares and trash undone, the reason not replaced, survives pulls and resets. Retry's entries, their order and payloads; Retry and Discard do nothing once the create has synced; Retry while a rename is being sent records nothing false; Discard leaves nothing behind.
- **Telling a rejected create apart:** a document in `conflict` with a server version is never offered Retry or Discard, and Discard refuses it.
- **Upgrade:** a `version(1)` database with each kind of `conflict` row opens as described, with its content intact.
- **Against local Supabase (`packages/db-tests`):** the existing forbidden-change and rejected-leave cases, plus a share of a trashed document.
- **Interface (React Testing Library):** every line of both word tables; unknown people; the badge in each list; the banner and its order; Dismiss, Retry and Discard with their failures, announcements and focus; what is hidden for a rejected create; the status line; phone layout.
- **Playwright, two users:** Ben, an editor, goes offline and renames the document. Ana makes Ben a viewer. Ben comes back online, sees the old title and `Not saved`, reads why, dismisses it, and it stays gone after a reload.

## Left to the builder

- File, type and function names, and how the dialog is opened and mounted (the share dialog's store field is a precedent).
- Whether the badge and the banner share one query.
- Spacing and sizes, from theme variables.
- Existing tests that assert `conflict` on grants, state rows and synced documents change with this design.

## Maintainer actions

None after approval: no Postgres migration and no dependency. The new Dexie version reaches each device when it loads the new app.
