# Record in the document where its text moves

Status: accepted (maintainer, 2026-12-17)

The Yjs binding can't move or split text. It saves Enter, a join, a heading or a list by deleting the text and writing a copy, which has new Yjs IDs. Undo does the same. So anything that points at text by its Yjs ID, as comments do, ends up pointing at deleted text.

Task 4.10b repaired comments afterwards: each device compared the document before and after a change and rewrote the anchors that broke. That comparison is a guess, and it loses a highlight in 7.8% of harsh random runs of offline edits. Matching the surrounding words brought that to 1.9%.

## Decision

1. **The device that makes an edit records it.** It alone knows exactly which letters became which. When an edit, undo or redo replaces text with a copy, it appends to a `Y.Array` named `textMoves` in the content doc: `[fromClient, fromClock, toClient, toClock, length]`. Records are only ever added.
2. **Readers follow the record both ways.** Two letters joined by a record, or by a chain of them, are the same letter. A comment stores the letters it is about and is shown where they are now. Nothing is rewritten, so devices have nothing to conflict over.
3. **This increments `CONTENT_SCHEMA_VERSION`**, although no node, mark or attribute changes. An app that doesn't record breaks highlights for everyone: with one of three devices not recording, 13% of random runs lost one. ADR 0004 then makes outdated apps read-only until they update.

## Consequences

- No highlight was lost in 2,959 random runs, and the devices never disagreed. In 2,568 of the 2,582 where the phrase survived, exactly it is highlighted. Comments no longer need write access, or anyone with the document open, to stay on their text.
- Every editor must record, with comments or without: `editorExtensions` always includes it.
- Placing threads is also faster: typing in 1,500 paragraphs with 200 threads takes about 3 ms a keystroke in Chromium, from 17.5.
- Documents grow: by 7–12% after heavy restructuring, not at all from typing. Records are never removed.
- An edit and its record are two Yjs updates, sent one after the other. Between them a highlight may be missing for a moment.
- Cut and paste is not followed: to the editor they are two unrelated edits.

## Considered options

- **Repair by comparing and by matching words.** Less change, but always partly a guess, and a short phrase can match elsewhere.
- **Comments as marks in the text.** Marks are copied with their text, but commenters can't write content, and it changes the content schema.
- **A binding that keeps IDs.** Yjs 13 has no move operation, and a block's type is fixed when it is created.
