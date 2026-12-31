# Lost-access page (task 5.3a)

Status: approved by the maintainer · 2026-12-30

**(call)** marks a decision the author made, not the maintainer. "The spec" means the [architecture spec](2026-12-01-domain-model-and-database-design.md). Builds on the [Trash design](2026-12-16-trash-design.md) ("The page for everyone else") and the [access changes design](2026-12-14-access-changes-design.md).

## Why

When someone's access to an open document is revoked, the server refuses the connection at once, and the editor locks under a "You don't have access to this document" banner. The text stays on screen until the next sync, up to 30 seconds later. Then the document is cleared from the device, and the page says only "This document isn't on this device.", with no way out. That reads like a fault in the app, not something that was done on purpose.

## Goals

- Someone whose open document goes sees that they no longer have access to it, and has a way back to their documents.
- While online, they see it within a second or two.

## Non-goals

- Remembering lost documents after a reload (approach 2 below).
- Saying whether access was revoked or the document was deleted forever. Pull reports both as `removed`, without a reason.
- Offering a copy. Spec §2 discards a revoked person's edits, and `authorize_copy` refuses them.
- Saying that unsynced edits were discarded **(call)**. The person who revokes is told; the person who loses access isn't, today or after this task.
- Telling someone about a document they don't have open. It leaves their lists, as now.

## Anti-goals

- Telling someone they lost access when they didn't: an owner who deleted the document themselves, or someone signing out.
- Clearing or hiding local content because of the server's refusal alone. Only a sync removes a document.

## Approaches (maintainer picked 1, 2026-12-30)

|                                  | How                                                                   | Trade-off                                                                                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. While it is open (chosen)** | The document route remembers, in memory, the document it was showing. | Web app only. After a reload, or from an old link, the page says "This document isn't on this device."                                                                             |
| 2. After reloads too             | A local table of lost documents, written wherever a sync removes one. | The same message every time, but it needs a new Dexie version and changes in `packages/sync`, and keeps a record of documents the person can no longer see. It can be added later. |

## The page

```
               (lock icon)
 You no longer have access to this document
Your access to "Old roadmap" has ended, or the
        document was deleted forever.
           [Back to documents]
```

- `LostAccessPage`, a new component in `apps/web/src/editor`, built on `FullPageState` with the `Lock` icon the banner uses. `FullPageState` already moves focus to the heading and keeps the menu button on phones.
- The title is the last one this tab showed, through `displayTitle`.
- "Back to documents" links to All documents, as on the Trash page.
- The line is true for a revoke, for leaving in another tab, and for a document deleted forever **(call)**.

## When it shows

The route shows it when all of these hold:

1. The document isn't on this device (no row, or a purged one).
2. This tab had it on this device earlier, under the same document ID, without leaving the document's page. The document screen and the Trash page both count.
3. The user's last known role on it wasn't owner. A document's owner loses it only by deleting it forever, so they keep "This document isn't on this device." **(call)**
4. The same user is still signed in on this device. Signing out clears the documents a moment before the tab goes to sign-in, so without this check the page would flash.

Otherwise:

| Case                                                                                  | What shows                                                          |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Signed out, or another account signed in                                              | An empty frame, until the route's guard moves the tab               |
| Any other missing document (after a reload, an old or mistyped link, the owner's own) | "This document isn't on this device.", now with "Back to documents" |
| Access comes back while the page is open                                              | The document, once a sync brings it                                 |

Only the tab that signs out runs the guard by itself, so a page left without its document runs it too (from the review, 2026-12-30). A second tab then goes to sign-in rather than staying empty. If the same user is back before it has moved, it shows "This document isn't on this device.": the sign-out took the document, not a loss of access.

The last role must outlive the rows. The document and the grant are read by separate live queries, so the role can turn `null` before the document does; that must not replace a known role.

## Syncing at once

When the server refuses the content connection with `forbidden` or `not_found`, the document screen calls `syncNow` once, as it does for Trash and a lowered role. The pull removes the document, and the page follows.

- This must also happen when the screen has just asked for a sync for another reason, such as someone made a viewer and then revoked. Today the reasons share one flag, which would hide the second.
- If the sync fails, or a change to the document is still being sent, the banner stays over the locked text until a later sync removes the document.
- Offline, nothing changes until the device is back online.

## Left to the builder

- Where the last-seen document is kept (a hook beside `useDocumentRow` is the likely place).
- How the "isn't on this device" message takes its button: `DocumentFrame` with an action, or a component of its own. Its words don't change, and focus still goes to the message.

## Scope

- `apps/web` only. No migration, dependency, Dexie version, editor schema or server change.
- Documents: the slice plan's 5.3a row, the design system's "Access lost" row, and pointers in the Trash and access changes designs.

## Tests

**Vitest and React Testing Library**

- The page replaces an open document that is removed, with its title, and focus on the heading.
- It replaces the Trash page when a trashed document is deleted forever.
- An owner who purges, and a document never seen in this tab, get "This document isn't on this device." with the button.
- Going from a lost document to another missing one doesn't carry the first one's message over.
- Signing out with a shared document open never shows the page.
- The role going before the document still counts as a known role, for an editor and for an owner.
- Access coming back shows the document.
- `forbidden` and `not_found` each sync once, also right after a sync for a lowered role.
- On a phone, the page has the menu button.

**Playwright** (each run at least 10 times alongside others)

- `access-changes.e2e.ts`: its last step expects the page, soon after the revoke, instead of the banner, and "Back to documents" opens the list.
- `offline.e2e.ts` (two tests) and `trash.e2e.ts`: they expect the page instead of the old message.
