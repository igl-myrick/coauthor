# Managing collaborators (task 4.4): design

Status: approved by the maintainer · 2026-12-14 · builder check answered 2026-12-14

This is task 4.4 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`), extending the share dialog from task 2.4 (`docs/superpowers/specs/2026-12-09-share-dialog-design.md`). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. "The design system" means `docs/superpowers/specs/2026-12-07-design-system-design.md`. Terms follow `GLOSSARY.md` (transfer, revoke, leave; never "remove", "kick" or "unshare").

**(call)** marks a decision the author made, not the maintainer.

## Intent

After 2.4 the owner can add people but can't change anything after that, and nobody else can see who has access. This task completes spec §2's sharing capabilities in the UI, as milestone 4 requires ("every online capability in spec §2 works in the UI"):

- the owner changes a collaborator's role, revokes their access, and transfers ownership;
- every collaborator can open the share dialog to see who has access, and anyone but the owner can leave, after the confirmation spec §2 asks for ("The UI confirms first, and warns if there are unsynced edits").

## Goals

- In the share dialog, on each collaborator row except the owner's, for the owner: a **role select** and a **"⋯" menu** with `Make owner` and `Revoke access`.
- A confirmation before a transfer.
- The **Share button for everyone** in the document header; for non-owners the dialog is read-only, with a `Leave document` button.
- A **Leave confirmation** that warns about changes that may be lost.
- Phone layouts for all of it (design system §4.5).

## Non-goals

- **Leave in the document list's row "⋯" menu.** This waits for 5.8 (maintainer, 2026-12-14): with a closed document, nothing on the device can tell whether its content has unsynced edits until 5.8's marker exists. Recorded on 5.8's row in the slice plan.
- Share for non-owners in the row "⋯" menu. The row menu stays as 2.4 left it (Open; Share for the owner).
- Invites (4.5), share links (4.6), the `allow_copies` toggle (4.11).
- Retrying, dismissing or explaining a rejected grant (4.9). A `Not saved` row keeps 2.4's text and gets no controls.
- A toast. Toasts are 5.5's; this task uses the dialog's live region and, after leaving, the page the user lands on.
- Any change in `packages/sync`, `apps/server` or the database. The repository functions (`shareDocument`, `revokeAccess`, `transferOwnership`, `leaveDocument`) and the server mutations (`20261205000400_mutations.sql`) already exist.

## Anti-goals

- Computing a role or a permission in TypeScript beyond reading the user's own grant (`useOwnRole`), as 2.4 does. The server decides; the UI hides what the user's role doesn't permit.
- Calling Supabase for any of these changes. Every one is an outbox write through `packages/sync`, so it works offline and syncs like every other metadata write.
- Letting a Leave discard edits silently. If the device can't be sure the user's edits reached the server, the confirmation says so.
- Controls on the owner's own row, or a way to give someone the owner role except by transfer.

## Constraints

- No new dependencies, no migration, no content schema change.
- `apps/web` only, with this design doc and the slice plan note. This includes one change to a shared shell component: `MenuEntry` items gain an optional `tone: 'danger'` (maintainer, 2026-12-14), rendered in the theme's danger color. Nothing that uses `Menu` today changes.
- ply only, per `PLY.md`; custom CSS uses ply's and the theme's custom properties.
- The row "⋯" menu uses the existing `Menu` component (`apps/web/src/shell/Menu.tsx`), which already becomes a bottom sheet on phones.

## Approaches

### Where Leave lives (maintainer, 2026-12-14: A)

|               | Approach                                                                                                                                | Trade-off                                                                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Chosen** | **Only in the share dialog, which non-owners open from the document header.** The document is open, so its content connection is there. | The warning can be as exact as the connection allows. Leaving from the list waits for 5.8.                                                                                    |
| B. Rejected   | **Also in the list row's "⋯" menu.**                                                                                                    | Easier to find, but for a closed document the device can't know whether content is unsynced, so the warning would be vague or missing. That breaks spec §2's promise to warn. |

### Row controls (maintainer, 2026-12-14: 2)

|               | Approach                                                                                        | Trade-off                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Rejected   | **One role select that also holds `Make owner` and `Revoke access`** (the Google Docs pattern). | Compact, but actions hide among roles, and a native `<select>` can't show Revoke as dangerous.                                                   |
| **2. Chosen** | **A role select, and a "⋯" menu per row** with `Make owner` and `Revoke access`.                | A role change is one step; the two harder-to-undo actions sit apart in the existing `Menu`, Revoke in the danger color. One more button per row. |
| 3. Rejected   | **Only a "⋯" menu per row**, the role as text.                                                  | Tidy, but the most common change, a role, becomes the longest.                                                                                   |

## Design

### Who sees what

The dialog has two modes, chosen by the user's own role from `useOwnRole`:

- **Owner:** everything 2.4 built (Add people, collaborators), plus the row controls below. No Leave.
- **Everyone else (editor, commenter, viewer):** the heading, the collaborators list with roles as text, and at the bottom a `Leave document` button (secondary, danger tone) **(call)**. No Add people, no row controls.

The heading stays `Share "{title}"` for both **(call)**: the button that opens it says Share, and the design system names it that.

**The header Share button shows for every role** on a live document, as the design system's §4.4 already says for 4.4. For non-owners it reads `People` (Lucide `Users`), the dialog's title is `People with access to "{title}"`, and a line above the list says `Only the owner can share this document.` (maintainer, 2026-12-14, after hand-testing: "Share" promised what a non-owner can't do; the glossary avoids "permission"). It stays hidden on a trashed document (non-owners can't open one anyway). The list row's menu is unchanged.

### Closing rules, revised

2.4 closes the dialog when the user stops being the owner. That rule now goes, since non-owners use the dialog. The dialog still closes when the document leaves the device, is trashed or purged, or the route changes. If the user's role changes while it is open (a transfer they made, or one an owner made elsewhere), **the dialog switches mode in place** **(call)**: after transferring, the former owner sees the read-only list with themselves as `Editor` and the new owner first, and the live region announces it (below). Focus moves to the dialog itself when the control that had it disappears **(call)**.

### Owner: changing a role

- Each collaborator row except the owner's gets a `<select>` (Editor, Commenter, Viewer) in place of the role text, labelled `Role for {name}` **(call)**. The select stays native, like Add people's.
- Choosing a value calls `shareDocument(db, documentId, principalId, role)` straight away. No confirmation: picking the old role again undoes it.
- The live region says `{name} is now {a commenter}` **(call)**.
- A row whose grant is waiting to sync can still be changed: it is one more outbox entry, and the outbox keeps order.
- A `Not saved` row (rejected grant) shows its role as text and no controls (non-goals).

### Owner: the row "⋯" menu

Beside the select, a `Menu` labelled `More actions for {name}`, with two items **(call: the order)**:

1. `Make owner`: opens the transfer confirmation.
2. `Revoke access`: in the danger color, through the new `tone: 'danger'` on `MenuEntry`. First asks **(maintainer, 2026-12-14, after hand-testing; this replaces the earlier "at once, no confirmation" call, since a revoke discards the person's unsynced edits)**: title `Revoke access for {name}?`, body `They'll lose access right away. Changes they haven't synced yet won't be saved.`, buttons `Revoke access` (danger) and `Cancel`, focus on `Cancel`; like the transfer confirmation, it goes without acting if the user stops being the owner. On confirm, `revokeAccess`. The row disappears (revoked grants are not collaborators), and the live region says `Revoked access for {name}`. Focus moves to the next row's select, or to the previous one's, or to the search field if the list holds only the owner **(call)**.

Every row keeps the menu, `Make owner` included, while its grant is waiting to sync: `grant.set` is pushed before `grant.transferOwnership`, and the server accepts the transfer once the grant exists.

### Transfer confirmation

Shown when the owner picks `Make owner`. A confirmation dialog (below):

- Title: `Make {name} the owner?`
- Body: `{name} will be able to share, trash and delete this document. You'll become an editor, and only {name} can make you the owner again.`
- Buttons: `Make owner` (primary) and `Cancel`. Focus starts on `Cancel` **(call)**, as the safer choice.

On confirm, `transferOwnership(db, documentId, principalId)`, then the dialog switches to its non-owner mode, and the live region says `{name} is now the owner`.

### Leave confirmation

Shown when a non-owner presses `Leave document`. Title `Leave "{title}"?`; body: `You'll lose access to this document, and it will be removed from this device. The owner can share it with you again.`; buttons `Leave` (danger) and `Cancel`; focus starts on `Cancel`.

**The warning about unsynced edits** is about content only. Pending metadata changes are not at risk: `removeDocumentLocally` leaves the outbox alone, and the outbox pushes in order, so a rename queued before leaving reaches the server before `grant.leave` and is accepted **(call, from the builder check)**. Counting outbox entries would also match the `userState.touch` that opening the document queues, so the warning would show almost every time offline.

The warning is added to the body when the open document's connection can't confirm that everything reached the server. With the connection `connected` and synced with `unsyncedChanges === 0`, nothing is at risk. In any other state (offline, connecting, paused, unreachable, or connected with unsynced changes), the device can't be sure **(call)**. The connection only learns the server's state while it is connected, so offline it can't count anything.

The warning: `Some of your changes may not have reached the server yet. If you leave now, they may be lost.` It says "may" both times **(call)**: the device can't be sure they're missing, and edits already queued on the shared socket can still go out when it reconnects (see "On confirm"). Viewers and commenters never see it, since the server refuses their content writes **(call)**. Their edits to the comments doc come with 4.10, which should revisit this rule.

**Changes set aside (added 2026-12-24, [refused edits design](2026-12-24-refused-edits-design.md), §3):** leaving also removes the copy kept of edits the server refused. If there is one, the body adds, whatever the role and the connection: `You have changes set aside from this document. If you leave now, they will be lost.`

The dialog reads the open document's connection through the content manager. The document is open, because Leave is reached only from its header. Since a later task (5.8) brings the row menu, how the dialog gets the state is left to the builder, as long as it never opens a connection to a document that isn't already open.

**On confirm:**

1. The document's content entry is closed **at once**, without the release grace period **(call)**. Otherwise, with edits in flight, the manager keeps the entry open for up to 30 seconds and keeps sending what the user just chose to discard; and the session's `y-dexie` persistence would still be attached while `leaveDocument` clears its rows. This means a new method on the content manager (for example `discard(documentId)`), which closes the entry whatever its leases. It does **not** destroy the shared socket **(call, from the builder check)**. While offline, the socket can still hold updates the provider sent, and it sends them on reconnect. Destroying it would drop every other open document's connection for a moment. A late upload is harmless, since until `grant.leave` lands the user still has access. The warning's "may be lost" allows for it.
2. `leaveDocument(db, documentId)` removes the document, its grants and content in one transaction and queues `grant.leave`.
3. The app goes to All documents. The share dialog closes (the document left the device, and the route changed).

Leaving works offline: it is local first, and `grant.leave` is pushed when the device reconnects.

### The confirmation dialog

One `ConfirmDialog` component for both confirmations: a native `<dialog>` opened with `showModal()` on top of the share dialog, `role="alertdialog"`, `aria-labelledby` the title, `aria-describedby` the body **(call)**. Escape and `Cancel` close it, with focus back on what opened it (the row's "⋯" button, or `Leave document`). A backdrop click doesn't close it **(call)**: a confirmation needs a decision. On phones it is a bottom sheet like the `Menu`'s, its buttons stacked full width (design system §4.5) **(call)**. 4.8 (delete forever) and 5.4 (sign-out) may reuse it.

### Phones

- The collaborator row wraps: avatar, name and email on the first line; the role select and the "⋯" button on the second, aligned with the name **(call)**.
- `Leave document` is full width at the bottom of the sheet.

### Offline and sync

- Every change here is an outbox write: role change, revoke, transfer and leave work offline and sync later.
- A change the server rejects becomes `syncState: 'conflict'` on its grant, which shows `Not saved` (2.4); reasons and actions are 4.9's.
- After revoking or transferring, the server's access check (4.3) moves the affected users' connections; this task depends on nothing in 4.3.

## Tests

Vitest and React Testing Library, with `fake-indexeddb` for Dexie:

- `OpenShareDialog`, owner mode: the role select writes a grant and an outbox entry with the chosen role; no controls on the owner's row or a `Not saved` row; Revoke asks first and Cancel writes nothing; confirmed, it writes `grant.revoke`, the row goes, focus moves as described; Make owner opens the confirmation, Cancel writes nothing, confirm writes `grant.transferOwnership` and switches the dialog to non-owner mode in place; live region messages.
- `OpenShareDialog`, non-owner mode: no Add people, roles as text, `Leave document` shown; the dialog stays open when the role changes and closes when the document leaves the device.
- Leave confirmation: no warning when connected and synced, even with outbox entries pending; the warning for each unconfirmed connection state; none for viewers and commenters; confirm discards the content entry, calls `leaveDocument`, and navigates to All documents.
- `ConfirmDialog`: focus starts on Cancel and returns to the opener; Escape cancels; the backdrop doesn't.
- `ShareButton`: shown for every role on a live document, hidden on a trashed one.
- `Menu`: an item with `tone: 'danger'` renders with the danger style; items without it are unchanged.
- Content manager: `discard` closes an entry with leases and edits in flight at once (its provider is gone; no grace timer), and leaves other entries connected.

Playwright (`apps/web/e2e/manage-collaborators.e2e.ts`, Chromium and Firefox; added after the final review, maintainer 2026-12-14): where focus lands when a confirmation or the share dialog closes, Escape in a confirmation closing only the confirmation, and B leaving a document A shared. jsdom has no inertness, so only a real browser can check focus return. It also covers 2.4's share dialog focus return, fixed here with the same cause (maintainer, 2026-12-14).

## Left to the builder

- File and component names within `apps/web/src`; how the row components split.
- How the dialog reads the open document's connection state.
- Spacing and sizes within the design system.

## Maintainer actions

None: no migration, no dependency, no schema change.

## Follow-ups for later tasks

- **5.8 (maintainer, 2026-12-14):** add `Leave` to the document list's row "⋯" menu once the marker can tell whether a closed document has content not yet uploaded, using this task's Leave confirmation.
- **4.10:** commenters write to the comments doc; revisit the Leave warning's rule that only editors' content state counts.
