# Threads one at a time (task 4.10f)

Status: approved by the maintainer · 2026-12-17 · built 2026-12-17 (see "As built")

Changes how comment threads show on the document screen, after the maintainer tried 4.10c on a long document. It replaces "Where threads show" in `docs/superpowers/specs/2026-12-16-comments-design.md` for desktop and tablet, and adds to "A thread". Everything else in that design stands: the data, anchors, highlights, rights, the composer, keyboard rules and the Tab rule for popovers.

Decisions marked **(maintainer)** are the maintainer's, from the conversation on 2026-12-17. Decisions marked **(call)** were made by this document's author; flag any you want changed.

## Intent

In 4.10c, wherever the page area has room (about 1,016 px), every open thread shows as a card in a margin to the right of the page, and the page moves left to make room. The maintainer found that it **takes too much of the screen**: about a third of it goes to a column that is often empty, when the nearest thread is pages away **(maintainer)**.

So threads are hidden by default. The text shows its highlights, and one thread pops in beside its highlight when someone opens it. Seeing every thread at once stays available as a setting.

## Goals

1. A document opens with only its text and highlights; the page stays centered and full width **(maintainer)**.
2. Clicking or tapping a highlight, or pressing the Comment shortcut with the caret in one, opens that one thread, close to the words it is about, with a short animation **(maintainer)**.
3. **Show all threads**, a setting, brings back 4.10c's margin **(maintainer)**.
4. Detached threads (their text is gone) are never removed; they have a view of their own, **Lost** **(maintainer)**.
5. When the person's own edit detaches threads, a small message says so and offers Undo, without taking focus **(maintainer)**.
6. Fixes found in testing 4.10c: selecting a thread no longer scrolls the page to the top, and the reply box's Cancel does something.

## Non-goals

- Saving settings to the account. Show all threads is saved per device, like Theme and the rail **(maintainer)**; account settings are a V2 task (spec §9).
- Moving a thread to other text (re-anchoring). Discussed and set aside **(maintainer)**.
- Warning before an edit detaches a thread, or blocking the edit **(maintainer)**.
- Previews on hover **(maintainer)**.
- Changing the phone layout beyond what this document says, the composer, highlights, or comment data.

## Anti-goals

- **Text that moves when a thread opens or closes.** The page never changes width for a pop-in: re-flowing a long document is slow, and the line just clicked would move under the reader **(maintainer, from the conversation)**.
- A thread removed or deleted because its text was. Comments are only deleted by their author.
- A message that takes focus, or interrupts typing.
- Focus or scroll moved by anything other than what this person did (unchanged from 4.10c).

## Constraints

- No new dependency, migration, or content schema change. If one turns out to be needed, stop and ask.
- The setting lives in the existing per-device preferences store (`apps/web/src/preferences-store.ts`, persisted in `localStorage`). Its stored shape is untrusted and merged as Theme's is.
- Glossary: in code and docs these are **detached threads**; the app shows them as **Lost** (glossary, added with this design) **(maintainer)**. Avoid "orphaned". "Delete" is only for comments and accounts.
- The 4.10c tests keep passing where behaviour is unchanged, including the typing-speed test.

## Approaches

|                         | Approach                                                                                                                                      | Trade-off                                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chosen (maintainer)** | **A floating thread card** beside its highlight, a new component reusing `CommentThread`; 4.10c's margin becomes the Show all threads layout. | One new component. Everything already built and tested stays as it is, and turning the setting on gives 4.10c exactly.                                    |
| Rejected                | **The margin, showing only the selected card,** laid over the page's right side.                                                              | Less new code, but the card sits at the page's edge rather than by its words, and the margin's layout assumes a column beside the page.                   |
| Rejected                | **The browser's popover and CSS anchor positioning.**                                                                                         | Anchoring to a span of text still needs script, and anchor positioning isn't dependable in Firefox and Safari yet; Floating UI would be a new dependency. |
| Rejected (maintainer)   | **The page narrows while a thread is open** and widens after.                                                                                 | Re-flows the whole document twice per thread, noticeably slow on long documents, and moves the text being read.                                           |

## The design

### Where threads show

| Room                                           | Show all threads off (the default)             | Show all threads on                     |
| ---------------------------------------------- | ---------------------------------------------- | --------------------------------------- |
| Desktop, the page area at least about 1,016 px | **A thread card** pops in beside its highlight | **Margin**, as 4.10c                    |
| Desktop with less room, and tablet             | **A thread card**, as above                    | **Side panel**, open, as 4.10c          |
| Phone                                          | **Bottom sheet with that one thread**          | Bottom sheet with all threads, as 4.10c |

- **The Comments button** in the header stays at every size, with its count, and opens the side panel (the bottom sheet on phones) **(call)**. Its count is every unresolved thread: with highlights, detached, and waiting for their text, so none is missed **(call)**.
- **The side panel is unchanged from 4.10c:** a column beside the page that narrows it while open **(call)**. Opening it is a deliberate choice to see the list, not a pop-in, so the one re-flow is acceptable; laid over the page it would cover the text being commented on.
- **With Show all threads on and too little room for the margin,** the panel opens with the document. Closing it hides it until the document is next opened; it doesn't change the setting **(call)**.
- **The panel's views** become **Open · Lost · Resolved** **(maintainer: the name)**. Open lists threads with highlights, in document order. Lost lists detached threads, then threads waiting for their text, under their 4.10c headings **(call)**. Resolved is unchanged.
- **Show all threads** is a switch at the top of the panel **(maintainer: the name; call: the place)**. Off by default. Saved per device **(maintainer)**.

### The thread card

- **Opens** on a click or tap on a highlight, on the Comment shortcut with the caret in a highlight (focus moves into the card, as 4.10c moves it to the thread), from a `?comment=` link, and for a thread just posted **(call: the last two)**. Where highlights overlap, the shortest wins, as now.
- **Where:** below the highlight's line, its left edge at the highlight's start and kept inside the page area; above the line if there is no room below **(call)**. It is laid over the text and never changes the page's width **(maintainer)**.
- **Looks** like a 4.10c margin card: the same `CommentThread`, with its replies, Reply, Resolve or Reopen and the ⋯ menu. Its highlight shows as selected while it is open.
- **Animation:** fades in and rises a few pixels, about 150 ms, by `opacity` and `transform` only; none with `prefers-reduced-motion` **(call)**.
- **Closes** on Escape (focus returns to the text), on a click outside it, on opening another thread, and when Tab leaves it (the app's popover rule) **(call)**. A reply with text in it keeps the card open, as 4.10c keeps a composer, so nothing written is lost.
- **Selected and open are two things** **(call)**. `?comment=` names the selected thread, in every layout, as in 4.10c. A card shows only while a thread is selected, Show all threads is off, and the panel is closed. Closing the card clears the selection.
- **Selecting a thread in the panel** selects it and scrolls the page to its highlight; it opens no card, since the panel already shows the thread **(call)**. Closing the panel with a thread selected opens its card.
- **Turning Show all threads on or off** keeps the selected thread selected: an open card becomes the selected margin card, or the other way round. Drafts are kept by thread, so a reply being written carries over **(call)**.
- **Starting a thread:** the composer opens as a card in the same place, under the selection **(call)**. Posting turns it into the new thread's card.
- **Someone else's thread arriving** never opens a card.
- **Phone:** tapping a highlight opens the bottom sheet with only that thread, and "All comments" to see the rest **(call)**.
- **Lost threads** (detached and waiting) have no highlight, so they open only from the panel.

### When your edit detaches threads

- When an edit made on this device detaches one or more threads, a message appears at the bottom of the screen: **"Thread moved to Lost. Undo"**, or **"3 threads moved to Lost. Undo"** **(maintainer)**. "Moved to", not "deleted", since nothing is deleted.
- It takes no focus, is announced once to screen readers (`role="status"`), and goes after about 8 seconds **(maintainer: no focus; call: the time)**.
- **Undo** is the editor's own undo: it brings the text back, and the highlight with it. The message goes as soon as this person changes the text again, so Undo never takes back a later edit of theirs **(call)**. Others' edits don't count: the editor's undo only ever takes back this person's own changes. Undo takes back what caused the message: it undoes an edit or a redo, and redoes an undo. Ctrl/Cmd+Z is always the editor's undo: after an edit it is the same as Undo, and after an undo it undoes one step further. Either way the message goes, since the text changed. Redo that detaches threads again shows it again.
- Not shown for others' edits or edits synced from elsewhere: there is nothing on this device to undo, and a large deletion would bring a burst of messages **(call)**. Those threads appear under Lost, and the count changes.

### Fixes from testing 4.10c

- **Selecting a thread scrolled the page to the top.** `useSelectedThread` changes the URL through the router, which resets scroll on navigation; it must not **(maintainer: found; call: `resetScroll: false`)**. A Playwright test clicks a thread far down the page and checks the scroll position stays.
- **Cancel under a reply did nothing** without text. The reply box becomes a one-line "Reply…" field that opens into the composer when clicked, as the design's sketch shows; Cancel clears it and closes it **(call)**.

## Tests

- Vitest and React Testing Library: the card opens from a highlight, the shortcut, a link and posting; closes on Escape, outside clicks, another thread and Tab, but not with a draft; never opens for someone else's thread; the composer card; the Lost view and the count; the setting on and off in every layout, and its stored value merged as Theme's; the message's text for one and several threads, no focus, Undo, going when the text changes again, and nothing for others' edits; the reply field and Cancel.
- Playwright, Chromium, Firefox and WebKit: open a thread far down a long document and the page doesn't scroll; reply in the card; delete a thread's text, see the message, Undo; Show all threads brings the margin back; on the phone project, a highlight opens the sheet with one thread.
- The 4.10c typing test stays, with Show all threads on, since that is the layout it measures.

## Changes to other documents

- **Comments design:** "Where threads show" points here for desktop and tablet; "A thread" gains the reply field.
- **Slice plan:** row 4.10f, one task with the two fixes in it **(maintainer)**.
- **Glossary:** "Lost" as the word the app shows for detached threads.
- **Domain spec §9:** a V2 item for account settings: Theme, the rail and Show all threads, saved to the account and synced; on a device's first sync the account's value wins, and an unset one takes the device's.

## Left to the builder

- Component and file names; how the card measures and follows its highlight while the page scrolls or someone edits.
- Exact spacing, shadow and animation curve within the design system.
- How the message is placed relative to the phone layout and other banners.

## As built

Calls made while building, where the design left room or a detail turned out otherwise:

- **The card** is drawn in the document's columns, not inside the editor's own elements, which Tiptap manages. It sits below the highlight's end, or above when there's no room below, and stays within the page's width.
- **An empty composer** closes when focus or a click leaves it, by the app's popover rule. One with text stays open, as the design says.
- **Escape** returns focus to the text for viewers and commenters too. On a read-only page the editor's own focus did nothing, so focus was lost; that was already so in 4.10c.
- **Escape belongs to what is innermost** (2026-12-22, milestone 4 review): in a comment's menu, or in "Delete this comment?", it closes only that; the thread and its card stay.
- **A changed edit** keeps the card open, as a reply with text does (same date). An edit opened and not changed doesn't: there is nothing to lose.
- **Resolving the card's thread** closes the card and returns focus to the text (same date). In the panel or the margin, focus goes to the next thread there. Reopening one under Resolved does the same; on a phone, with no thread left there, focus stays on the sheet.
- **Saving or cancelling an edit** returns focus to that comment's "⋯" button (same date).
- **Threads on the same words** share one highlight element, so the panel scrolls to a thread by where its text is (same date).
- **Posting a reply** keeps focus in the thread (on the "Reply…" field), so Escape still closes the card.
- **On a phone**, closing the one-thread sheet also closes the thread; otherwise the sheet would open again at once.
- **The message** counts every thread one change detaches. That includes typing over a phrase, where the tracker detaches the thread a step after the edit. It shows only to people who can change the text.
- **The message leaves out resolved threads** (2026-12-22, milestone 4 review): they stay under Resolved, so nothing moved to Lost.
- **After an undo or redo**, the message waits until the record of moves says which letters came back (same date). Undoing a heading, a list or an Enter brings a thread's text back as new letters, and for a moment its thread looks detached; the message used to appear then, though the highlight was still there.
- **Undo** is the editor's undo, so it takes back one undo step. Yjs merges edits less than half a second apart into one step, so an edit that quick after the one before it is undone with it, as Ctrl+Z would.
- **Selecting a thread from the panel** brings its highlight into view, scrolling the page only as far as needed. Selecting never scrolls to the top.
