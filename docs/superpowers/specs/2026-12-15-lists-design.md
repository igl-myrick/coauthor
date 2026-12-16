# Lists (task 4.7): design

Status: approved by the maintainer · 2026-12-15 · builder check answered 2026-12-15

This is task 4.7 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It extends the All documents list (2.2) and its row menu (2.4, `docs/superpowers/specs/2026-12-09-share-dialog-design.md`), within the design system (`docs/superpowers/specs/2026-12-07-design-system-design.md`). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

coauthor is mostly for people who share and organize a lot (design system §1), but today every document sits in one list. This task gives them ways back to a document: the ones they opened lately, starred, or were given by someone else. It also gives them a way to put a document out of sight without trashing it. An owner can't leave a document, so archiving is their only way to tidy up short of Trash, which purges after 30 days (spec §2).

## Goals

- Four lists beside All documents: Recent, Starred, Shared with you, Archived. They read from Dexie, so they work offline.
- Star, Unstar, Archive and Unarchive from any list's row menu, for every role.
- Opening a document records it for Recent.
- Three leftovers: searching "untitled", the heading during phone search, and the phone menu's backdrop.
- Phone layouts for all of it (design system §4.5).

## Non-goals

- The Trash list, and Move to trash in the row menu (4.8).
- A "⋯" menu in the document header. It doesn't exist yet, so starring and archiving happen in lists only.
- Leave in the row menu (5.8), Make a copy (4.11), and showing rejected changes (4.9).
- Searching across lists, searching content, choosing a sort order, and bulk actions.
- An undo toast (toasts come in 5.5). Archived and the row menu are the way back.

## Anti-goals

- A second copy of the owner and collaborator lookup.
- Copying Dexie data into Zustand or a Query cache.
- An Archive action that appears to do nothing in the list it was chosen from.

## Constraints

- No migration, no dependency, no content schema change, no new Dexie version. `starred` and `archived` can't be indexed (spec §5), so the lists filter in memory, as All documents does.
- `setStarred`, `setArchived` and `recordOpened` already exist in `packages/sync`, with tests. UI code calls those.
- ply only, per `PLY.md`.

## Approaches

### Where an archived document shows (maintainer, 2026-12-15: A)

|               | Approach                    | Trade-off                                                                                                                |
| ------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **A. Chosen** | **Only in Archived.**       | Archive does the same visible thing in every list. A starred document leaves Starred while archived, but keeps its star. |
| B. Rejected   | **Recent and Starred too.** | Recent stays a full history, but Archive would seem to do nothing there, and rows would need an "Archived" badge.        |

### How the lists are built (maintainer, 2026-12-15: 1)

|               | Approach                                                                                       | Trade-off                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **1. Chosen** | **One query that takes the list's name, one page component, and a small route file per list.** | Names are looked up in one place, and 4.8 can add Trash. It reworks code that already works.       |
| 2. Rejected   | **One `/lists/$list` route.**                                                                  | Fewer files, but it must handle made-up list names, and All documents stays a special case at `/`. |
| 3. Rejected   | **A query per list.**                                                                          | Simple files, but the owner and collaborator lookup is copied five times.                          |

## Design

### The lists

Every list holds only live documents: not trashed, not purged.

| List            | Route       | Holds                                                                   | Order               | Time column |
| --------------- | ----------- | ----------------------------------------------------------------------- | ------------------- | ----------- |
| All documents   | `/`         | Not archived                                                            | Last edited, newest | Last edited |
| Recent          | `/recent`   | Not archived, and opened at least once                                  | Last opened, newest | Last opened |
| Starred         | `/starred`  | Not archived, and starred                                               | Last edited, newest | Last edited |
| Shared with you | `/shared`   | Not archived, and the user's own live grant has a role other than owner | Last edited, newest | Last edited |
| Archived        | `/archived` | Archived                                                                | Last edited, newest | Last edited |

- "Last edited" order is today's: by `contentEditedAt`, else `createdAt`, then by ID.
- Times are compared as instants, not strings: pulled and local timestamps have different formats.
- Recent has no length limit. **(call)**
- `/shared` is a signed-in list; the existing `/share` route redeems a share link. They are unrelated.
- After transferring ownership, a user finds the document in Shared with you, because they are now an editor. That follows from the definition.

### The code

- `all-documents.ts` becomes a document list query that takes the list's name. Each list is one entry in a table: which documents it holds, how it sorts, its title, its time column, and its empty-state words. The owner and collaborator lookup stays as it is.
- Each item also carries whether it is starred and archived, and when it was last opened.
- One page component draws the heading, the search, the list and the messages below. Each route file names its list and nothing else.
- `ItemRow` and the column labels take the time's label ("Last edited" or "Last opened") instead of assuming it. `ItemRow` still knows nothing about documents, so V2's project rows can use it.
- The existing All documents tests carry over with the new function name.

### The rail

Links in this order: All documents, Recent, Starred, Shared with you, Archived, with the icons fixed in the design system §3.7. They work as All documents does: `aria-current` on the current one, tooltips when collapsed, and the phone drawer closes when one is chosen. All documents must be current only at `/`.

On phones, the "+" New document button is in every list's header, because the phone drawer has no other one. **(call)**

### The row

```
 ☰  Essay draft ★        You          (A)(B)    Dec 14        ⋯
 ☰  Trip plan            Ana Silva    (C)       3:12 PM       ⋯
```

- A starred document shows a small filled star after its title, with the screen-reader text "Starred". A long title is cut short before the star is. It shows in every list, on phones too. **(call)**
- The star is an indicator, not a button. The row menu changes it.

**Row menu:** Open, Share (owner only, as today), Star or Unstar, Archive or Unarchive. The label says what choosing it does.

The menu opens above its "⋯" today. With two more entries it would no longer fit above the first rows and would have to scroll. So the row menu opens below its button when it fits there, else on whichever side has more room. **(call, found while planning)**

### What happens after choosing

- The write goes to Dexie and the list updates by itself. There is no confirmation: every action can be reversed.
- A screen reader hears `Starred "{title}"`, `Unstarred "{title}"`, `Archived "{title}"` or `Unarchived "{title}"`, through the existing `useAnnouncement`.
- If the row stays, focus stays on its "⋯" button.
- If the row leaves the list (archiving, unarchiving in Archived, unstarring in Starred), focus moves to the "⋯" of the row that took its place, else of the row before it, else to the list's heading. Focus moves only if it went with the row, as Pending invites does. Positions are those of the rows shown, after any search.
- If the write fails, an alert above the list says `Couldn't star "{title}". Try again.`, with the matching verb. It clears at the next action. **(call)**

### Empty lists

| List            | Heading                   | Line                                                                   |
| --------------- | ------------------------- | ---------------------------------------------------------------------- |
| All documents   | Start your first document | Documents you create, and those shared with you, appear here. (as now) |
| Recent          | Nothing opened yet        | Documents you open appear here.                                        |
| Starred         | No starred documents      | Star a document to find it here.                                       |
| Shared with you | Nothing shared with you   | Documents others share with you appear here.                           |
| Archived        | Nothing archived          | Documents you archive appear here.                                     |

- All documents keeps its New document button; the others have no action.
- Now that Archive has a button, All documents can be empty because everything is archived, and "Start your first document" would be wrong. It then says `All your documents are archived`, with the line `Find them in Archived.` ("Archived" links to the list) and the same New document button. **(call)**
- A search with no match says what it says now, in every list.

### Recording an open

- Each time a document's screen opens, the app calls `recordOpened` once. Opening another document counts again; resizing the window or losing the connection doesn't.
- It happens offline too, and never waits for the content to load.
- `recordOpened` already ignores a trashed document, so an owner reading one in Trash doesn't change Recent (spec §2).
- A page that says the document isn't on this device, or is in Trash, records nothing.
- A failure is logged and never shown: it must not get in the way of reading.
- A newly created document is in Recent at once, because creating it opens it.

### Search

- Search filters the list it is in, by the title the app shows. So "untitled" finds documents with an empty title.
- Moving to another list clears the search. **(call)**
- While phone search is open, the `<h1>` stays in the page for screen readers (`sr-only`) and is hidden from view.

### The phone menu's backdrop

On a phone, the row menu's bottom sheet sits inside the row's stacking context, so its backdrop doesn't dim the top bar (2.4's follow-up). The sheet opens in the browser's top layer, as the popover already does. `Menu.test.tsx` has a test saying the sheet stays outside the top layer; it changes with this decision. All of the app's phone menus use this sheet, so the account menu, the formatting toolbar's "More" and the share dialog's menus are checked in a browser too. **(call)**

## Signing out after opening a document offline (maintainer, 2026-12-15: A)

Sign-out is refused while any change waits in the outbox ("1 change hasn't synced yet. You can sign out once it has."). The same rule guards signing in as someone else on the same device. Recording an open queues a change, so without an exception just opening a document offline would block signing out, though the user changed nothing.

- **A. Chosen: opens don't count.** `clearAll` in `packages/sync/src/session.ts` stops counting `userState.touch` entries, in the refusal and in the number it reports. Signing out offline can lose only when a document was last opened. This is the one code change outside `apps/web`, and an exception to spec §5's "show how many changes would be lost"; spec §5 gets a one-line note.
- **B. Rejected: leave it.** Nothing outside `apps/web` changes, but people see a warning about a change they never made until 5.4, whose count would have the same problem.

## Testing

- **Query (Vitest, `fake-indexeddb`):** what each list holds and leaves out (trashed, purged, archived, never opened, own documents, revoked grants), each order, mixed timestamp formats, and a starred document that is archived and then unarchived.
- **Components (React Testing Library):** row menu entries by role and state; announcements; focus when a row leaves from the middle, the end, or as the last row; focus staying when the row stays; a failed write; every empty state; "untitled" search; the heading during phone search; the rail's links and current item; the phone layout.
- **Sign-out (Vitest, `fake-indexeddb`):** a waiting open alone lets `clearLocalData` and `bindUser` clear; any other waiting change still refuses, and the count leaves opens out.
- **Recording an open:** once per opened document, again for another document, not for a trashed or missing one, and a failure doesn't break the screen.
- **Playwright:** one signed-in user creates a document, finds it in Recent, stars it and finds it in Starred, archives it and finds it only in Archived, then unarchives it. At a phone width, the open row menu covers the top bar.

## Left to the builder

- File, type and function names.
- How the page learns that a row has left, within the focus rules above.
- The star's exact size and color, from theme variables, at 3:1 contrast or better in both themes.

## Maintainer actions

None: no migration, no dependency, no schema change.

## Follow-ups for later tasks

- **4.8 (Trash):** adds its list as another entry in the same table, with its own row menu.
- **4.9 (Rejected changes):** a document whose create was rejected can still be opened, starred and archived. The server rejects those changes, and the local state row is then removed, so a star disappears without a word. Hide Star and Archive there, or keep the values until the create is retried.
