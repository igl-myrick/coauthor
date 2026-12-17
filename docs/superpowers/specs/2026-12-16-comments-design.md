# Comments (tasks 4.10a, 4.10b and 4.10c)

Status: approved by the maintainer · 2026-12-16

Slice plan task 4.10, "Comments", split in three (maintainer, 2026-12-16): **4.10a**, focus and selection in read-only documents; **4.10b**, comment data, anchors and syncing; **4.10c**, everything on screen. All three are designed here; each gets its own plan and branch, in that order. Terms follow `GLOSSARY.md`; a **highlight** here is the marking of a thread's text on the page, not the text highlight format.

Decisions marked **(call)** were made by this document's author, not the maintainer; flag any you want changed.

## Intent

Milestone 4 is done when every online capability in spec §2 works in the UI. Commenting is one of them: a commenter, editor or owner selects text and starts a thread, others reply, and the thread is resolved when it has been dealt with. Today the server stores and authorizes the comments `Y.Doc`, and device storage and clearing cover it, but the web app never opens it.

## Goals

1. Anyone who may write comments can start a thread on a selection, reply, edit and delete their own comments, and resolve and reopen threads (spec §7.4's rules).
2. Everyone who can open the document sees its threads and their highlights, live, with authors' names, or "Unknown user".
3. A highlight stays on its text through ordinary editing and undo, for every collaborator.
4. A thread whose text is gone stays open, shows the words it was about, and can still be answered and resolved (maintainer, 2026-12-16).
5. Commenting works offline and syncs later. Comments that haven't reached the server are never dropped without a warning.
6. Viewers and commenters can select text with the keyboard, and other people see their carets (maintainer, 2026-12-11).

## Non-goals

- Mentions, notifications, reactions, rich text in comments, suggested edits.
- Comments on a whole document, or on anything but a span of text.
- Server-side checks of which threads a writer changes (spec §7.4, known limitation).
- Presence on the comments `Y.Doc`. The server keeps dropping it.
- Following text through cut and paste, or deleting and retyping it.
- Detecting comments refused after losing write access offline (5.3), counting unsent comments at sign-out (5.4), and uploading them without opening the document (5.8). See "Changes to other documents".

## Anti-goals

- **A highlight on the wrong text.** A lost highlight is acceptable; a misleading one is not. Nothing here guesses where text went.
- A comment write that changes the content `Y.Doc`, its undo history or the content schema.
- Copying comments into Dexie tables, Zustand or TanStack Query. The comments `Y.Doc` is their owner (`CLAUDE.md`, data ownership).
- A read-only editor that can change content, even only on the reader's own screen.

## Constraints

- No new dependency, migration, or content schema change. If one turns out to be needed, stop and ask.
- Commenters can't write content, so a thread can't be stored as a mark in the text.
- Anchors are Yjs relative positions (spec §7.4). **They break more often than the spec assumed.** The editor's Yjs binding saves many edits by deleting the old text and writing a copy, and an anchor points at the old text. See "What was tested".
- The content and comments docs sync separately, so a comment can arrive before the text it is about, and the other way round.

## What was tested

Throwaway tests on 2026-12-16 with the installed versions (Tiptap 3.35.1, `@tiptap/y-tiptap` 3.3.1, `yjs` 13.6.33) and real editors.

**Without repair,** the highlight is lost for everyone when someone, earlier in the same paragraph, presses Enter, or joins the paragraph to the one above, or turns it into a heading or list. It is also lost when its text is deleted and the deletion undone: only the device that undid it can still resolve the anchor, and only until it reloads.

**With the repair designed below,** every one of those cases keeps its highlight, including undo after the text was edited, after someone else edited around it, and when the text was deleted in two steps.

**The offline case** (maintainer asked for it to be tested): a device makes one of those edits before it has received the comment. It can't repair a thread it doesn't know about. Repairing only a device's own edits lost the highlight in all of these; having devices that do know the thread also repair when the edit arrives fixed Enter, joining, headings, lists, and typing elsewhere or inside the phrase, whichever of the two docs arrived first. Cut and paste still loses it.

**Random offline edits:** three devices making random edits, with partial syncs in random order. All figures are from deliberately chaotic editing of four short paragraphs, not a prediction of real use.

|                                                  | No repair | Own edits only | Own and incoming edits, with the stretch limit     |
| ------------------------------------------------ | --------- | -------------- | -------------------------------------------------- |
| Runs                                             | 228       | 228            | 901                                                |
| Highlight lost though its exact text was present | 143 (63%) | 94 (41%)       | 136 (15%)                                          |
| Devices disagreed after syncing                  | 0         | 0              | 0                                                  |
| Repairs that never settled                       | 0         | 0              | 0                                                  |
| Highlight included unrelated text                | 0         | 3              | 3, each by a few words; 6 more hidden by the limit |

The last row is the one way the repair can be **worse than a lost highlight**: when devices restructure the same paragraph at the same time, Yjs keeps both copies of it, and an anchor's two ends can land in different copies. The stretch limit below bounds it. It affects only what is drawn; no comment or content is lost.

Two or three runs in each set also stopped with `Cannot join bulletList onto paragraph`, including with no repair at all. It comes from ProseMirror's `splitBlock` command in a list, not from comments. It is out of scope here and noted as a follow-up.

## Approaches

**Read-only selection, 4.10a** (maintainer, 2026-12-16):

|            | Approach                                                   | Trade-off                                                                                                            |
| ---------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **Make the page focusable and handle the selection keys.** | The page stays truly read-only. The app handles the arrow keys itself.                                               |
| Rejected   | **Make it editable and block every change.**               | The browser handles the keys, but one missed case shows a viewer's typing as real, and phones may open the keyboard. |

**Syncing, 4.10b** (maintainer, 2026-12-16): **a second connection per open document**, on the shared socket, opened with the content's. Connecting only when the comments area opens was rejected: highlights would be out of date. Storing comments as marks in the text was ruled out: commenters can't write content, and it needs a schema change.

**Keeping highlights on their text, 4.10b** (maintainer, 2026-12-16):

|            | Approach                                                                | Trade-off                                                                              |
| ---------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **Chosen** | **Follow each highlight through edits and rewrite anchors that break.** | Handles ordinary edits exactly, without guessing. Needs care so devices agree (below). |
| Rejected   | **Repair after undo only.**                                             | Simpler, but Enter or a heading change still loses the highlight.                      |
| Rejected   | **Search for the saved words.**                                         | Also survives cut and paste, but a short phrase can match somewhere unrelated.         |

**Layout on desktop, 4.10c** (maintainer, 2026-12-16): **the margin when there is room, otherwise the tablet side panel.** Shrinking the page to always fit a margin was rejected: lines get shorter and rewrap.

## 4.10a: focus and selection in read-only documents

`packages/editor` and `apps/web`.

- While the editor isn't editable, for whatever reason (viewer, commenter, trashed, outdated app, content error, server answer), its element has `tabindex="0"` and `aria-readonly="true"`, and stays `contenteditable="false"`. Tiptap's built-in `Tabindex` extension already sets `tabindex="0"` on an editable editor and removes it from a read-only one; its `value` option keeps it in both. Only `aria-readonly` follows `editable`.
- A small extension, `readOnlySelection`, moves and extends the selection from the keyboard: arrows, word movement (Ctrl or Option with arrows), Home and End, Ctrl/Cmd with Home and End, each with Shift to extend, and Ctrl/Cmd+A for the whole document. It uses the browser's `Selection.modify`, so movement follows the rendered lines and text direction. It does nothing while the editor is editable. It dispatches only selection changes, never a document change.
- **The first step proves** that `Selection.modify` works in a non-editable element in Chromium and Firefox, and that ProseMirror picks the selection up. If it doesn't, the extension moves ProseMirror's own selection instead **(call)**.
- The reader sees their own caret when the selection is empty and the editor has focus. A browser draws none in non-editable text, so the extension draws one **(call)**. Arrow keys scroll it into view.
- Read-only users' carets then reach others with no server change: `yCursorPlugin` publishes a cursor whenever the editor's element has focus, and the server already relays read-only connections' presence.
- On phones, tapping read-only text never opens the on-screen keyboard.

**Tests.** Vitest: `aria-readonly` follows `editable` both ways and `tabindex` stays; keys never change the document and do nothing while editable. Playwright, Chromium and Firefox: a viewer tabs into the page, selects words with Shift and the arrows, and copies them; typing, pasting, cutting and dropping change nothing; an editor sees the viewer's caret with their name.

## 4.10b: comment data, anchors and syncing

`packages/editor` (the data and anchors) and `apps/web` (the connection). Nothing new on screen except the Leave warning and the status line.

### The data

As spec §7.4, with one change:

```
Y.Map 'threads': threadId → Y.Map {
  id, createdBy, createdAt,
  anchor: { from: Uint8Array, to: Uint8Array },  // was anchorFrom and anchorTo
  quote: string,
  resolvedAt?: string, resolvedBy?: string,
  comments: Y.Array<Y.Map { id, authorId, body, createdAt, editedAt?, deletedAt? }>
}
```

**Why one `anchor` value (changes spec §7.4):** anchors are now rewritten. As two keys, two devices repairing at once could leave one's start with the other's end. One value is replaced whole. No stored comments exist, so nothing migrates.

All reads and writes go through functions in a new entry point, `@coauthor/editor/comments` **(call)**:

- **Create** (selection, body), **reply**, **edit**, **delete**, **resolve**, **reopen**, each one Yjs transaction.
- **Delete** sets `deletedAt` and empties `body`, so deleted text isn't kept in the current state. A deletion wins over an edit made at the same time.
- A thread whose comments are all deleted is **hidden, not removed**, so a reply made offline meanwhile brings it back **(call)**.
- **Replying to a resolved thread reopens it (call).** If someone resolves a thread while another person, offline, replies to it as an open one, it ends resolved.
- `body` is trimmed plain text, not empty, at most 10,000 characters **(call)**. `quote` is the selected text, with a line break between blocks, cut at 500 characters **(call)**.
- **Reading never throws.** A modified client can write anything here, so a malformed thread or comment is skipped **(call)**.
- The caller passes the current user's ID. Who may edit, delete or resolve is a function here, taking the user and whether they are an editor or owner, so the UI has one rule.

### Where a highlight is

An anchor starts at the first character (it doesn't grow when text is typed just before it) and ends at the last (nor just after). Text typed inside is included.

Resolving an anchor against the open document gives one of:

- **Placed:** a range with at least one character.
- **Detached:** the text is gone: no character is left between the ends, the block holding an end is deleted, or the range breaks the stretch limit. Deleting only part of the phrase, its first or last word included, **shrinks** the highlight to what is left; Yjs resolves a deleted end to the nearest surviving text beside it.
- **Waiting:** the anchor names text this device hasn't received. Decided from the content doc's state vector, never by a timer. A waiting thread is not called detached.

**Anchors are resolved as everyone else resolves them:** without following Yjs's local record of undone deletions (`createAbsolutePositionFromRelativePosition(…, false)`). Otherwise the device that undid a deletion sees a highlight that nobody else does.

**The stretch limit:** a range holding more than twice the quote's length plus 200 characters is detached **(call)**. The full length of the selected text is needed for this, so a quote that was cut also stores it as `quoteLength`. Every device computes it from the same values, so they agree.

### Repair

A plugin in the content editor tracks each thread's placed range and, after every document change, works out where it should be:

| Change                     | Where the range should be                                                                                                                                                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| This device's own edit     | ProseMirror's mapping of the old range through the edit. An end whose own character was deleted or typed over moves in, past any text that replaced it                                                                                          |
| This device's undo or redo | The longest range given by the stored anchor or an earlier one this device remembers, resolved **with** undone deletions followed. Only an anchor whose own first and last characters are there counts; if none does, as for an incoming change |
| An incoming change         | Compare the document's text before and after, ignoring block boundaries. With the longest common start and end set aside, a range end inside either is moved exactly; an end inside the changed middle gives no answer                          |

If the stored anchor now resolves to less than that, or after this device's own edit to anything else, the device writes a fresh one. Rules that keep this safe:

1. **Never guess.** No answer means no repair.
2. **Check before writing:** the new anchor must resolve, as others will resolve it, to exactly the intended range. Otherwise nothing is written.
3. **Only widen,** except to leave out text this device typed or pasted over an end of the phrase. A range that shrank because text was really deleted is not a break.
4. **Only devices that may write comments now repair:** role, trash state and the comments connection's answer, the same test as the UI's.
5. **Never after a `contentError`** (below).
6. A repair touches only `anchor`, and is not undoable by the user.
7. **Earlier anchors are for undo only.** Each open editor remembers up to 50 for each thread: those it replaced, and those for what was left when a phrase lost an end. They are never written to the comments, and are forgotten when the editor closes.

Several devices may repair the same break at once. They write the same place, and the last write wins. The comparison is only run when a highlight has broken, so ordinary typing costs one anchor check per thread.

**Known limits, accepted:** cut and paste; delete and retype; an offline edit combined with other changes on both sides of the phrase; and a break that arrives when no device that had the thread placed opens the document again with write access. In each, the thread becomes detached, which the UI handles. If identical words sit side by side and one is deleted, the highlight may stay on the other.

In rare cases the highlight ends up only on text someone typed inside the phrase while others' offline edits replaced the rest of it (7 of 2,735 random runs). Accepted too (maintainer, 2026-12-17). **Left for 4.10c:** typing over a phrase with text that shares its first or last letter ("brave new" → "bold") leaves that letter highlighted, because the Yjs binding keeps it.

### Outdated apps and content errors

An outdated app may still comment; the server allows it. What matters is whether the editor shows the same text as the `Y.Doc` **(call)**:

- **Outdated, without a `contentError`:** everything works, new threads, highlights and repair included. What such an app may not know about is an attribute, which doesn't move any text; an unknown node raises a `contentError`.
- **After a `contentError`:** positions can't be trusted, so no highlights are drawn, no thread can be started and nothing is repaired. Threads still list, oldest first and not called detached, and replying, editing, deleting and resolving work.

### Syncing

- Each open document holds two docs: content as now, and comments, persisted under `{documentId}:comments`. Both open, connect, pause, resume, close and are discarded together, over the one shared socket.
- The connection code takes the document kind; today it is fixed to content. The comments connection has no presence.
- Each has its own state. Their answers differ on purpose: a commenter's content is read-only and their comments are not, and an outdated app's content is read-only while its comments are not.
- **A comments problem never blocks the content.** If comments can't load, the document opens, with no threads and commenting off.
- **Closing a document** waits for unsent comments as it does for unsent content, within the same 30-second grace.
- **The Leave warning** shows for editors when either doc may have unsent changes, and now for commenters when comments may. Viewers never see it.
- **The status line** says "Saved" only when both are in. Otherwise it shows content's state first, then comments' **(call)**. For a commenter, "Up to date" becomes "Saved", since they can now write something.
- A failed save of comments on the device shows the same banner as for content.

### Tests

- **Convergence** (`CLAUDE.md`'s Yjs layer): two docs with threads, replies, edits, deletions and resolves applied in different orders; anchors under concurrent content edits.
- **Repair, named cases:** every edit under "What was tested", as the device's own edit, as an undo, and as an incoming edit.
- **The offline case (maintainer, 2026-12-16):** for every edit, the editing device doesn't have the comment yet. In three arrival orders: content first, comments first, and by way of a third device while the commenter is away. Each asserts the exact highlighted words, or detached for cut and paste. On every device, not only the one that repairs.
- **Random offline edits:** the three-device test above, kept as a permanent test with fixed seeds, about 200 runs **(call)**. It asserts that no comment code throws, every device shows the same highlight, writes stop once synced, no comment is lost, and no highlight passes the stretch limit. It also records how often highlights are lost, and fails if that rises well above the rate found when it is written.
- Waiting versus detached when comments arrive before their text. Trimming the first or last word shrinks the highlight, and undoing that restores it. No repair for viewers or after a `contentError`; an outdated app without one can start a thread and repair. Malformed data is skipped.
- **Against the real server** (as `content-manager.live.test.ts`): a comment reaches another device and survives a reload; a commenter's comment sent just before closing the document arrives; a role change moves each connection correctly.

## 4.10c: comments on screen

`apps/web`, and an extension in `packages/editor` that draws highlights as decorations.

### Starting a thread

- A **Comment** button (Lucide `MessageSquarePlus`) ends the toolbar's link group. **Commenters see a toolbar with only this button**; viewers see none (design system §4.4). It is disabled without a selection of text, and after a `contentError`.
- Shortcut: Ctrl/Cmd+Alt+M **(call)**.
- It opens a composer where the card will go, with the text highlighted as a preview. **Comment** posts; **Cancel** or Escape closes. Ctrl/Cmd+Enter posts too. If someone deletes the text meanwhile, the composer stays and the thread is posted detached, so what was written isn't lost **(call)**.

### Where threads show

| Room                                                | Threads                                                                                                                             |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Desktop, the page area at least about 1,016 px wide | **Margin:** cards to the right, each level with its highlight; cards that would overlap move down, and the selected one stays level |
| Desktop with less room, and tablet                  | **Side panel,** from a Comments button in the header                                                                                |
| Phone                                               | **Bottom sheet,** from a highlight or the same header button                                                                        |

- Room is measured on the page area, not the window, so collapsing the rail can bring the margin back. The page moves left to make room only when there are open threads or a composer **(call)**.
- The design system opens the phone sheet from the header's "⋯" menu, which doesn't exist yet, so the header's **Comments** button does it, at every size, with the number of open threads **(call)**. Where the margin shows, the button opens the panel over it.
- The panel and sheet have two views, **Open** and **Resolved**. Open lists threads in document order. Resolved is the only place resolved threads show; they have no highlight on the page **(call)**.
- **Detached threads come last,** in the margin, panel and sheet, under "Text no longer in the document", with their quote. Waiting threads sit there too, under "Waiting for this text to sync".

```
Hello [brave] new world      │ Ana · 2h
                             │ Is this the word?
                             │ Ben · 1h
                             │ Good question
                             │ [Reply…]                Resolve
                             │ ───────────────────────────────
                             │ Text no longer in the document
                             │ "the old sentence"
                             │ Cara · 3d
                             │ Is this still true?
```

### A thread

- Each comment shows its author's avatar, name, time, "Edited" if it was, and its text with line breaks kept. A "⋯" menu on your own comments has **Edit** and **Delete**; Delete asks first, with `ConfirmDialog`.
- A deleted comment shows "Comment deleted" while the thread has others.
- Names come from the profiles on this device by `authorId`, **including people who no longer have access**: their revoked grants keep their profiles here. The presence lookup lists current collaborators only, so it isn't enough. Missing profiles and tombstones show "Unknown user".
- **Resolve and Reopen:** the thread's author, editors and the owner.
- **Selecting a thread** (its card, or its highlight) emphasizes both and puts `?comment={threadId}` in the URL, replacing the history entry. Opening such a link selects the thread, in whichever layout applies, and scrolls to it. An ID that isn't there is dropped from the URL once comments have synced **(call)**. Where highlights overlap, a click selects the shortest **(call)**.
- Highlights use a theme variable and an underline, so they don't rely on color alone and stay distinct from the text highlight format. They meet contrast in both themes.
- Viewers, and the owner of a trashed document, see threads without any controls.
- An unfinished reply or composer stays until it is posted or cancelled, as long as the document is open. Leaving the document discards it **(call)**.

### Keyboard and screen readers

- Each thread is an `article` labelled with its author and quote. The margin and panel are a `complementary` region, "Comments". From a highlight, the Comment shortcut with no selection moves focus to its thread; Escape in a thread returns to the text **(call)**.
- Posting, resolving and deleting are announced, and focus goes somewhere sensible after each: the thread, the next thread, or the page.
- Someone else's new comment never moves focus or scrolls the page.

### Popovers and Tab

Decided for the whole app, as the slice plan asks (maintainer, 2026-12-16): **a non-modal popover closes when Tab moves focus out of it**, and focus goes on to where Tab was taking it. This changes the toolbar's color and link panels. A composer or reply with text in it stays open, so nothing written is lost. **Phone sheets follow the same rule (call):** today Tab can move focus behind a sheet's backdrop, where it can't be seen. The comments side panel isn't a popover and stays open.

### Tests

- Vitest and React Testing Library: each role's controls; composing, replying, editing, deleting, resolving and reopening; detached, waiting and resolved threads; "Unknown user" and former collaborators; each layout, at phone width too; `?comment=`; the Tab rule for every popover; contrast of highlights in both themes.
- Playwright, Chromium and Firefox: a commenter starts a thread and the owner sees it, replies and resolves it; **a commenter comments while an editor, offline, presses Enter before the phrase, and after reconnecting both see the highlight on the same words**; a comment made offline arrives later; the thread stays when its text is deleted.

## Changes to other documents

With this design, on the 4.10a branch:

- **Slice plan §4:** 4.10 becomes 4.10a, 4.10b and 4.10c, in that order. 5.3, 5.4 and 5.8 also cover the comments doc.
- **Spec §7.4:** the single `anchor` value, `quoteLength`, and a pointer here for how anchors are kept on their text.
- **Design system §4.4 and §4.5:** the header's Comments button, and the side panel on desktops without room.
- **`GLOSSARY.md`:** **Detached thread**: "An open thread whose text is no longer in the document" **(call)**.

## Maintainer actions

None expected: no migration, dependency or content schema change.

## Left to the builder

- File, component and function names; how margin cards are placed; spacing and sizes within the design system.
- How components subscribe to the comments doc (`useSyncExternalStore` is expected).
- The exact number of random runs, within a test time of about 20 seconds.

## Follow-ups

- `Cannot join bulletList onto paragraph` from `splitBlock` in some list states: find out whether pressing Enter can cause it in the app.
