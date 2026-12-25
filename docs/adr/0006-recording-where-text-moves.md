# Record in the document where its text moves

Status: accepted (maintainer, 2026-12-17)

Amended 2026-12-17 (maintainer): compact per-session storage.

Amended 2026-12-24 (maintainer): a reset after refused edits may rewrite an anchor.

The Yjs binding can't move or split text. It saves Enter, a join, a heading or a list by deleting the text and writing a copy, which has new Yjs IDs. Undo does the same. So anything that points at text by its Yjs ID, as comments do, ends up pointing at deleted text.

Task 4.10b repaired comments afterwards: each device compared the document before and after a change and rewrote the anchors that broke. That comparison is a guess, and it loses a highlight in 7.8% of harsh random runs of offline edits. Matching the surrounding words brought that to 1.9%.

## Decision

1. **The device that makes an edit records it.** It alone knows exactly which letters became which. When an edit, undo or redo replaces text with a copy, it adds to the content doc's `Y.Map` named `textMoveSessions`. Each editing session has its own list there, under its Yjs client ID, and adds one chunk an edit: the day it was written, then each move (`fromClient, fromClock, toClient, toClock, length`) as small whole numbers (`packages/editor/src/text-move-codec.ts`). A chunk that isn't exactly right is skipped whole. Records are only ever added.
2. **Readers follow the record both ways.** Two letters joined by a record, or by a chain of them, are the same letter. A comment stores the letters it is about and is shown where they are now. Nothing is rewritten, so devices have nothing to conflict over. **One exception (2026-12-24):** when a document is reset because the server refused someone's edits, the reset may rewrite the anchors of that person's own comments, only for letters the server refused. No other device ever gets those letters, so the comment would wait for them forever (`docs/superpowers/specs/2026-12-24-refused-edits-design.md`, §4).
3. **This increments `CONTENT_SCHEMA_VERSION`**, although no node, mark or attribute changes. An app that doesn't record breaks highlights for everyone: with one of three devices not recording, 13% of random runs lost one. ADR 0004 then makes outdated apps read-only until they update.

## Consequences

- No highlight was lost in 2,959 random runs, and the devices never disagreed. In 2,568 of the 2,582 where the phrase survived, exactly it is highlighted. Comments no longer need write access, or anyone with the document open, to stay on their text.
- Every editor must record, with comments or without: `editorExtensions` always includes it.
- Placing threads is also faster: typing in 1,500 paragraphs with 200 threads takes about 3 ms a keystroke in Chromium, from 17.5.
- Documents grow, from restructuring rather than typing. With 100 threads, measured in Chromium after reloading: 10,000 edits over 40 sessions take 210 KB, from 102 KB without records; 40,000 edits over 160 sessions take 715 KB, from 260 KB; 600 paragraphs restyled 40 times take 611 KB, from 516 KB. One array of five numbers a move took 317 KB, 1,196 KB and 1,084 KB. (An earlier figure of 7–12% was wrong: it counted deleted text that undo keeps in memory.) Typing and Enter cost about the same either way: 1 to 3 ms a keystroke and 3 to 7 ms for Enter.
- Records are never removed. Because chunks are dated by session, old sessions could later be cleaned up without another format change: merging their chunks, and dropping records whose text is completely gone. That isn't built. In throwaway tests it lost no comment once every device had synced, but 7 of 893 when done straight away, so it needs its own decision.
- An edit and its record are two Yjs updates, sent one after the other. Between them a highlight may be missing for a moment.
- Cut and paste is not followed: to the editor they are two unrelated edits.

## Considered options

- **Repair by comparing and by matching words.** Less change, but always partly a guess, and a short phrase can match elsewhere.
- **Comments as marks in the text.** Marks are copied with their text, but commenters can't write content, and it changes the content schema.
- **A binding that keeps IDs.** Yjs 13 has no move operation, and a block's type is fixed when it is created.
