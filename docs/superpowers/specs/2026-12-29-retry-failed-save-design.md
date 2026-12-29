# Retry a failed save (task 5.15)

Approved by the maintainer on 2026-12-29.

## Problem

Hocuspocus counts a document as unsaved only while a save is scheduled. When a save fails, it logs the error and schedules nothing, so until the next edit the document looks finished:

- If the last person then leaves, the document is dropped from memory, and the edit is gone from the server. Their device may have it marked as uploaded, so it goes back only if they open the document there again.
- If the save fails after everyone has left, nothing tries again. The document stays in memory, and a shutdown waits for it until the host ends the process.

## Goals

- An edit the server has received is stored once the database answers again, whoever has left.
- A shutdown always finishes before Render ends the process.

Not a goal: changing when an app counts an edit as uploaded.

## Approaches

1. **Schedule the save again through Hocuspocus's own timer (chosen).** The document counts as unsaved, so it stays in memory, new edits join the waiting save, and the last person leaving or a shutdown runs it at once.
2. **Retry inside the save.** It needs its own delays, saves queue up behind it while people type, and nothing can hurry it.
3. **Count an edit as uploaded only once it is stored.** It would cover a crash too, but it changes how the app and server talk to each other, and still needs the retry and the limit. Not planned.

## Design

**Retry.** When `mergeAndStore` fails, the server's `store` calls Hocuspocus's `storeDocumentHooks` for the document, then throws the error on, so Hocuspocus logs it as before. The next try comes after the usual `debounce`, 2 seconds, and so on until one works. A late save is safe, because saves merge (5.14). postgres.js waits up to 20 seconds between attempts to connect, so in a long outage some tries take longer.

**Shutdown limit.** `destroy()` waits at most 25 seconds, counted from when it is called, for documents to be stored. Then it logs the names of those still open, which may be unsaved, stops retrying, and closes the database pool. Render ends a process 30 seconds after asking it to stop, by default ([deploys](https://render.com/docs/deploys)).

## Tests

Against a real server and database, with saves made to fail:

- A save fails, then the last person leaves without another edit: the edit is stored.
- The last person leaves, and that save fails: the edit is stored, and the document leaves memory.
- An edit made while saves fail is stored with the earlier one.
- A save that fails during a shutdown is tried again, and the shutdown finishes.
- Saves that never work: the shutdown ends at its limit and names the document.
- A save that never ends: the shutdown ends at its limit.
- A document trashed while its save waits: nothing is stored, and it leaves memory.
- A database connection lost during a save: the edit is stored.

## Limits

- If the database is down for the whole shutdown, or the server crashes, edits it hasn't stored are gone from the server until someone who has them opens the document again on that device.
- If the database comes back during a shutdown, postgres.js may notice too late.
- During an outage, unsaved documents stay in memory, and each failed try is logged.
- If the database still answers but can't store anything, for example with a full disk, each unsaved document is read, merged and tried again about every 2 seconds, even with nobody connected. Many large ones would slow the server. Growing pauses would need timers of our own, so they were left out.
- With `debounce: 0`, which only tests use, a failed save is tried again without a pause.
