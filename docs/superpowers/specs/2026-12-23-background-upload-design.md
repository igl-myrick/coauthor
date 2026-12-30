# Background content upload (task 5.8)

Status: approved by the maintainer · 2026-12-23

**(call)** marks a decision the author made, not the maintainer. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`.

## Why

Content and comments written offline upload only while their document is open. Close the document before reconnecting and the changes stay on the device until someone opens it again. The device also can't tell which documents are in that state, so signing out can clear changes nobody else has.

5.8 fixes both: the device knows which documents have changes waiting, and uploads them by itself.

It also fixes a bug found while planning it (maintainer, 2026-12-23): after a reconnect, the header can say "Saved", and the Leave confirmation can skip its warning, while offline edits are still on their way.

## Goals

- Changes to a closed document's content or comments upload once the device is online, without opening the document.
- The device can list the documents with changes waiting, offline and after a restart. 5.4 (sign-out) and 5.2 (sync status) read this.
- "Saved" shows after a reconnect only once the server has every edit made before it.
- An edit saved on the device is never listed as uploaded unless the server received it.

## Non-goals

- **Anything on screen.** 5.4 and 5.2 show it.
- **Leave in the row menu**, and the owner who loses ownership with Share open: new task 5.8a (maintainer, 2026-12-23).
- **Uploading while the app is closed.**
- **Edits the server refuses** (5.3). They stay waiting. Since 2026-12-24, those refused because the role was lowered don't: see "Refused changes".
- **Time limits on metadata sync requests** (5.2).

## Anti-goals

- Losing or clearing content for any server answer.
- Showing the user as present in a document they don't have open.
- Slowing typing.
- Asking again and again about a document the server refuses.

## Approaches (maintainer picked A, 2026-12-23)

|                                    | How                                                                                             | Trade-off                                                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Last uploaded edit (chosen)** | Record, for each content key, the last saved update row the server has. Later rows are waiting. | Saving an edit is what makes it waiting, so none can be missed. Existing documents start as waiting without an upgrade step. Relies on `y-dexie`'s row numbers. |
| B. Separate flag                   | Set a flag with each edit, clear it after upload.                                               | `y-dexie` writes the edit itself, so the flag is a second write that a closing tab can miss.                                                                    |
| C. Copy of the server's state      | Store a summary and compare.                                                                    | Exact, but every document must be loaded to check it.                                                                                                           |

## What "uploaded" means

The server has received the change. It saves to Postgres up to 10 seconds later, so a received change can still be lost on the server in two cases:

- **The server crashes first.** Accepted, as the maintainer was told on 2026-12-23.
- **The owner trashes the document first.** A trashed document stores nothing. Accepted the same way **(call, from the builder check)**.

In both, the change is still on the device that made it, and uploads when that device next opens or edits the document. Until then the device lists it as uploaded, so signing out would lose it.

## The record (`packages/editor/src/persistence.ts`)

A new table, `contentUploads: 'key'`, with rows `{ key, through }`. `key` is the content key (`{id}` or `{id}:comments`). `through` is the number (`i`) of the last update row the server has; no record means none.

**A key is waiting** when its `contents` row exists and its highest update row number is above `through`. Rows received from the server don't count. For a document with nothing saved since the record, this reads row numbers only.

- `y-dexie` numbers rows upward and never reuses a number, and its compression keeps the highest number of the rows it merges. So compression never makes a waiting edit look uploaded.
- Changes received from others are saved as rows too, marked as received, and don't count as waiting (changed 2026-12-24, [open documents design](2026-12-24-open-documents-at-risk-design.md)). Compression drops the mark; the merged row then waits until the server is asked, which costs one extra check.
- Copies and imports are waiting from the start, because `saveContent` adds a row.

Three changes to the interface:

- `waitingContent(db)`: the document IDs with changes waiting, and which of the two docs (content, comments).
- `markUploaded(db, key, snapshot)`: `snapshot` is a Yjs snapshot of what the server is known to have. In one transaction, it reads the rows after `through` in order and moves `through` up to the last one the snapshot contains, stopping at the first it doesn't. An edit another tab saved, which this doc hasn't seen, therefore stays waiting. It never lowers `through`, and does nothing if the `contents` row is gone.
- `clearPersistence` and `clearAllPersistence` clear these records too, and `contentTables` includes the table, so every existing clear stays in one transaction.

Rows are in Yjs's V2 format. Yjs exports the containment check for V1 only (`snapshotContainsUpdate`), so convert first with `convertUpdateFormatV2ToV1`.

`LocalDatabase` gets a `version(3)` that adds the table, with no upgrade function. Every document already on a device therefore starts as waiting and connects once to check. This is local bookkeeping, not a synced entity: no migration and no shared types.

## Asking the server what it has (`apps/web/src/content/`)

The record moves only on **the server's own answer**, never on the connection's `synced` and `unsyncedChanges`. Those can say everything has arrived too early (builder check, confirmed in the source): Hocuspocus resets its count to 1 on each connect, while edits queued offline are each acknowledged separately, so the first acknowledgement can bring the count to 0 with others still on their way.

**The answer.** Whenever a client starts a sync, the server replies with two messages: its state vector (sync step 1), and the client's missing changes, which always include the server's whole delete set (sync step 2). Together they make a snapshot of what the server has. The connection reads both from the provider's `message` event, builds the snapshot with `Y.createSnapshot`, and hands it to `markUploaded`. The server answers read-only connections too. Checked with Yjs 13.6.33: the comparison is right for insertions, for deletions, and when the server is ahead.

The answer is used once the messages have been applied, so changes it brought are already being saved.

**When it is asked:**

- Every connect does it already. On a writable connection whose first answer lacks some of the doc, the connection asks again with `provider.forceSync()` until an answer has everything: at once, then after 300 ms, doubling up to 5 seconds **(call)**.
- 3 seconds after the user's own last change, on any connection **(call)**. So it costs nothing while they type.
- After a received change, only if something is still waiting on the device, which is checked within 5 seconds (changed 2026-12-24, as above). Someone else's typing doesn't put off the check on the user's own edits.

A document closed before its last answer stays waiting, and the uploader checks it. A failed `markUploaded` is logged and changes nothing else.

**The bug fix.** `ConnectionState` keeps its shape, but `synced` changes meaning. After each connect it is false until, on a writable connection, an answer contains the whole doc, or, on a read-only one, the server has answered. Asking again later never turns it back to false. The status line and the Leave warning already need both `synced` and a count of 0, so they need no change. A released document also stays open until both hold, not only the count.

"The whole doc" means the edits and deletions it has integrated. If someone's edit reaches the server without the one it builds on, the server keeps it as pending and passes it on, but its state vector never reaches it until the author sends the missing edit. Counting it would leave everyone else at "Syncing…" for good.

The builder first reproduces the bug with a failing test. If it can't be reproduced, they say so; the record still needs the server's answer.

## The uploader

A module beside the content manager, created in `main.tsx`.

**One tab.** It holds the Web Lock `coauthor-upload:{database name}` for its lifetime, as the sync worker does with its own. Without Web Locks it doesn't run.

**When it looks for work (call):** on getting the lock, `online`, window focus, sign-in, and every 30 seconds while online. The interval also covers a refreshed token, documents closed in another tab and creates that have just synced. It doesn't watch the database, so typing costs nothing.

**Also when a document closes** (added 2026-12-29, 5.2, [sync status design](2026-12-29-sync-status-design.md)), in any tab, once its `coauthor-open` lock is free, and not while offline: coming back online looks anyway. The tab where it closed asks the one that uploads, over a `BroadcastChannel` named after the upload lock; without `BroadcastChannel`, only documents closed in the uploading tab are looked at sooner. Why: a document closed within about 3 seconds of the last keystroke still counts as waiting, though the server may have it all, and only an upload finds out. Left to the interval, that could take 30 seconds, long enough for the rail to say "1 document waiting" while everything works.

**What it uploads.** Documents that are waiting and:

- belong to the device's signed-in user, who is also the manager's;
- are on the server (`changeSeq` is set), so a rejected create is never tried;
- aren't open in any tab. An open document uploads itself;
- have a doc waiting that the server hasn't refused as it is now (below).

To know what is open in other tabs, each tab holds a shared Web Lock for every document opened for a screen, until it closes: `coauthor-open:{database name}:{id}`. The uploader checks with `navigator.locks.query()` and skips those **(call)**. If a document is opened elsewhere just after the check, both tabs connect for a moment, which is harmless.

**How.** Up to 3 documents at a time **(call)**. The content manager opens each as a background hold: it has no lease, and its presence state is `null`, so nobody sees the user there. If the user opens the document meanwhile, the lease shares the entry and presence starts as usual. When the lease goes, presence stops, and the hold carries on.

The hold ends, and the entry closes unless a lease has it, when:

- both docs are finished: `synced` with a count of 0, or read-only and `synced`, or refused. A read-only or refused doc with changes left stays waiting;
- the content is refused;
- the connection drops, or 60 seconds pass **(call)**. The next round tries again;
- the content can't be loaded. Logged, and not tried again until the app restarts.

**Removed meanwhile** (added 2026-12-29, 5.2). Opening a document adds its `contents` rows if they are missing. If it is removed just then (left, purged, access lost, or signed out, in any tab), that would bring them back with nobody to clear them, and connecting would fill them with its text. Reading the document's row just before opening isn't enough, because the removal can begin during that read. So the manager checks again (`still-here.ts`):

- It waits until both docs have loaded, or failed to. Then, in one write transaction over `documents`, `syncMeta` and the content tables, it checks that the document's row is there and that the same user is signed in. Only then does the document connect.
- **The row is gone:** the content is cleared in that transaction, and the hold ends as `interrupted`. No document has content without a row: a copy's are saved together, and every removal clears both.
- **The row is there, but another user is signed in:** the hold ends the same way, and nothing is cleared. The document is shared with the new user too, and the content may be theirs, with edits not yet sent.
- The check runs even if the entry closes first (a pause, a time limit, `discard`), because its rows may already be on their way in. If the check itself fails, nothing is cleared, and nothing connects for the upload.
- A screen that opens the document meanwhile shows it at once, and connects after the check.

**Refused changes.** When a doc finishes with changes the server won't take, the uploader remembers it in memory, for content and comments separately: its highest row number, and the `changeSeq` of the document's row and of the user's own grant. It tries that doc again only when one of these differs, or after a restart **(call)**. So a restore or a role change brings a new attempt without the client working out roles, and a new comment uploads even if the content was refused. A new edit costs one more attempt, never a loop.

**Since 5.3 (2026-12-24, [refused edits design](2026-12-24-refused-edits-design.md), §2):** if the refusal is because the user's role was lowered, the hold also resets that doc to the server's version and sets the edits aside, so nothing stays waiting. A reset that fails isn't remembered as a refusal, and the next round tries again.

**Stopping.** Signing out, losing the session and switching user end every hold through the manager's `pause`, `resume` and `closeAll`. Leaving or purging uses `discard`, which ends a hold too. `stopOnUpgrade` stops the uploader and releases its lock.

## Tests

- **`packages/editor`:** new content is waiting; marking clears it; an edit saved after the snapshot, or by another tab, stays waiting; a deletion counts as a change; compression in each state (all uploaded, some, none); received changes; `saveContent`; both clears; a mark after a clear writes nothing.
- **`packages/sync`:** a version 2 database upgrades with its content intact and waiting; sign-out, leaving and a pulled removal clear the records.
- **`apps/web` against the in-process server:**
  - content and comments written offline in a closed document reach the server;
  - **several edits made offline, with the connection dropped after the first acknowledgement:** the rest stay waiting, then upload;
  - **the bug:** the same reconnect never reads `synced` with a count of 0 before the server has every edit;
  - a viewer's clean document is finished on the first answer;
  - a commenter's comments upload while their content is read-only, including a new comment after a refused content edit;
  - refused changes stay waiting, aren't retried, and are retried after a restore or role change;
  - a rejected create never connects;
  - others never see the uploader's presence;
  - opening a document mid-upload shares it, and closing it again doesn't end the upload;
  - two tabs upload once, and documents open elsewhere are skipped;
  - pause, a user switch, `discard` and an upgrade each stop it;
  - a document left, or a sign-out, during the last check or while it loads leaves no `contents` row, and nothing connects; another user's content stays; a screen that opens it meanwhile works normally.
- **Playwright (`background-upload.e2e.ts`):** with a document open, go offline, type and comment, return to the list, go online; a second person sees both, and never sees the first person as present. Also after closing that tab with another still open.
- The existing typing guard (`comments-typing.e2e.ts`) still passes.

## Changes to other documents

- **Slice plan:** 5.8's row narrows; new row 5.8a, any time after 5.8. 5.4's count can include documents whose changes the server refused, or that were in Trash and never checked, so its words should say "may not have uploaded".
- **Spec §5:** `version(3)` and the table.
- **`CLAUDE.md`:** the persistence interface list gains `waitingContent` and `markUploaded`.

## Left to the builder

Names and file layout, test fixtures, and how the manager represents a hold.

## Maintainer actions

None before merging: no migration, no dependency, no document schema change.

When releasing: 5.10 is merged but not in `production` (checked 2026-12-23). A tab is protected from this database upgrade only if it already runs 5.10, so release 5.10 to `production` before the release that includes 5.8. Hosted data is throwaway until V1 ships, so skipping that costs little for now.
