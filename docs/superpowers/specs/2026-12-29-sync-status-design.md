# Sync status

Status: approved by the maintainer · 2026-12-29 · task 5.2. One known limit, "Syncing…" while typing when answers are slow, was found while building and awaits the maintainer's decision.

**(call)** marks a decision the author made, not the maintainer. Builds on the [sync worker](2026-12-07-sync-worker-design.md), [background upload](2026-12-23-background-upload-design.md) and [open documents at risk](2026-12-24-open-documents-at-risk-design.md) designs, and fills the status slot of the [design system](2026-12-07-design-system-design.md) (§5).

## Why

Only an open document says whether its changes reached the server. Everywhere else, someone who worked offline, or whose sync is failing, has no way to tell. A stalled sync request also holds up every later sync, with no time limit.

## Goals

- The rail always says how syncing stands, the same in every tab, and never claims more than is known.
- It counts the **documents** waiting (maintainer, 2026-12-29), and their rows are marked.
- A sync request that hangs is given up and tried again.

## Non-goals

- Changing the document header's status line, or "Not saved" (4.9, 5.3).
- Reviewing overlapping edits (5.9), toasts (5.5), or a "Sync now" button.
- A status outside the drawer on phones: the rail is in the drawer there, and rows still show their badge.

## Anti-goals

- "All changes synced" while syncing is known to fail.
- Flicker, or a screen reader interrupted by routine syncs.
- Slowing typing.

## Approaches (maintainer picked A, 2026-12-29)

How a tab learns that syncing isn't working. Only one tab syncs; the count comes from the local database in all three.

|                                      | How                                                                       | Trade-off                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **A. Tabs tell each other (chosen)** | The syncing tab announces how its syncs go on the channel it already has. | Every tab agrees, and a failure shows with nothing waiting. A little more in the worker. |
| B. Save it in the database           | The syncing tab writes each result to Dexie.                              | A tab closed mid-sync leaves a stale state, and every sync writes.                       |
| C. Only what's waiting               | No failure state; what waits too long shows as waiting.                   | Least code, but says "All changes synced" when the server is down and nothing waits.     |

## 1. Which documents are waiting

A document is waiting when the server isn't known to have a change of the user's to it: an outbox entry other than `userState.touch`, content or comments in `waitingContent`, or an edit that failed to save here (`unsavedDocuments`). This is `documentsAtRisk`'s `unsent`, without its `rejected` ones. Set-aside edits and rejected changes belong to "Not saved" and don't count.

`packages/sync` gets a read for this that also says whether each document waits for its metadata, its content or both, and shares its rules with `documentsAtRisk` rather than repeating them.

**Documents open in this tab** are judged by their own connection where only their content or comments wait, because the stored record lags about 3 seconds behind the last keystroke:

- its header would say "Saved": not waiting;
- its connection is `offline` or `unavailable`: stuck at once (below), as its header says so too;
- otherwise: like any other document.

**Stuck.** A waiting document is stuck once it has waited 30 seconds **(call)** while online. The time is kept in memory, per tab, and starts again when:

- the user edits it again (its `last` row number, or its outbox entries, change). Otherwise nonstop typing in one tab would look stuck in another;
- the app comes back online;
- the device wakes from sleep. Time asleep isn't time spent trying.

**Closing a document asks for its upload at once**, in whichever tab uploads ([background upload design](2026-12-23-background-upload-design.md), "The uploader"). Closed soon after typing, it would otherwise count as waiting until the next round, up to 30 seconds later, and show as stuck though everything works.

**What is counted.** Offline or not syncing (§3, rows 1–4), every waiting document. Otherwise, only the stuck ones. A list row has a badge exactly when its document is counted **(call)**, so the number and the badges agree. The number can be higher than the badges in view: a document may be in another list, or gone from this device with its deletion still waiting.

**Cost.** Typing saves on every keystroke, and each save would rerun the read. It runs at most once a second **(call)**, once per tab, shared by the rail and the lists, plus once before "Syncing…" shows (§3). The result is derived state outside React, read through `useSyncExternalStore` as the content manager's is. It isn't copied into Zustand or TanStack Query.

**A failed read** of what waits keeps the last status and is tried again every 5 seconds until one works. Giving up would leave "All changes synced" up for good. The exception is a read that fails because the database was closed or the read was aborted, as when the page closes or the app updates: nothing is tried again until the next change.

## 2. How syncing is going

The worker keeps one of these, and lets the app read it and subscribe:

| State     | When                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------- |
| `unknown` | Nothing heard yet, or nothing for 3 minutes **(call)** in a tab that isn't syncing (a browser can freeze the one that is) |
| `working` | The last sync worked, or failed only once                                                                                 |
| `failing` | Two syncs in a row failed                                                                                                 |
| `paused`  | The server refused the session (`SyncAuthError`)                                                                          |

- **A failed sync is tried again after 5 seconds (call)**, once; after a second failure, the usual triggers take over. So one lost request never shows a warning, and a real outage shows in seconds. This replaces the "one failure if something is waiting" rule first proposed.
- **Failures while the browser is offline don't count.** Otherwise coming back online would start with "Can't reach the server". For the same reason, coming back online forgets earlier failures and turns `failing` into `unknown`.
- A run that ends because the user changed or signed out says nothing.
- A first failure from `unknown` stays `unknown`.
- **A sync that works ends the pause (call).** Today one started by focus or by coming back online can work while the worker stays paused, so its regular syncs stay off.
- **A token that couldn't be refreshed because the server is unreachable is an ordinary failure**, not `paused`. The Supabase transport treats both as a refused session today; it will tell them apart with `isAuthRetryableFetchError`, as `ask-session.ts` does. Otherwise a long outage would read "Not syncing" and stop the retries.

**Between tabs.** The syncing tab posts its state after every run, every minute whatever it is doing (a paused worker has no runs), and when asked. Other tabs ask when they start, and take what they hear. A tab that takes over the lock runs at once, so it announces soon. Older versions of the app ignore the new messages. Without `BroadcastChannel`, tabs that aren't syncing stay `unknown`.

Where Web Locks are missing there is no worker, and the rail says "Not syncing" (§3).

This covers titles, sharing and lists, which go through Supabase. **Text goes through the collaboration server**, which this doesn't watch: if only that is down, closed documents show as waiting after 30 seconds, and open ones at once.

## 3. The rail's status line

The first that applies:

|     | When                                                                                         | Words                                                                        | Icon                  |
| --- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------- |
| 1   | No session                                                                                   | Today's sign-in notice, then "2 documents waiting." if any                   | warning               |
| 2   | The browser is offline                                                                       | "Offline · 2 documents waiting", or "Offline · changes saved on this device" | `CloudOff`            |
| 3   | `paused`, or no worker                                                                       | "Not syncing · 2 documents waiting", or "Not syncing"                        | `CloudOff`            |
| 4   | `failing`                                                                                    | "Can't reach the server · 2 documents waiting", or "Can't reach the server"  | `CloudOff`            |
| 5   | A document is stuck                                                                          | "2 documents waiting"                                                        | `CloudOff`            |
| 6   | A document is waiting, or the state is `unknown` and the app opened less than 30 seconds ago | "Syncing…"                                                                   | `RefreshCw`, spinning |
| 7   | `working`                                                                                    | "All changes synced"                                                         | `Check`               |
| 8   | Otherwise: nothing is waiting, but this tab doesn't know how syncing is going                | "Your changes are synced" **(call)**                                         | `Check`               |

One document is "1 document waiting". Tones and icons match the document header's.

- **"Syncing…" replaces "All changes synced" only after a second**, as in the header; the two share that code. Any other change shows at once. At startup the line stays empty for that second.
- **When the second is up, the rail reads what waits once more**, without the pause between reads, and says "Syncing…" only if that is still so. Otherwise a change sent within milliseconds could flash it, because the next regular read also comes a second later. If that read fails or takes over a second, "Syncing…" shows anyway. The header needs no such read: it follows the connection itself.
- **Routine syncs show nothing**: "Syncing…" is about the user's changes, not requests.
- **Row 1 keeps today's notice**, collapsed too: its icon and its "Sign in again" link stay in view, and only its words gain the count.
- **Collapsed, in every other row**, only the icon shows, as a button named "Sync status". Hovering or focusing it shows the words as the rail's other tooltips do, and pressing it keeps them open, since a tablet starts collapsed and has no hover. The words stay in the status region for screen readers.

## 4. List rows

A counted document's row has a badge: a cloud icon and "Waiting" (read out as "Waiting to sync", the share dialog's words), in the warning color. It isn't a button. "Not saved" takes the slot when both apply.

## 5. A time limit

Each request to the server, a push batch or a pull page, is given up after 30 seconds **(call)**, counting the time to get the session. The limit is in the worker, so it holds for any transport, and passes an `AbortSignal` that the Supabase transport hands to the request.

A request given up is a failed sync: its batch stays in the outbox, and an answer that comes later is ignored. Sending the batch again is safe, because the server recognizes each `mutationId`. A stalled request can hold the sync lock in an old tab for 30 seconds at most.

## Known limits

- Another tab shows "Syncing…" while someone types in a document here, until 3 seconds after they stop.
- "Can't reach the server" also covers a server that answers with an error, and the rare failure of the local database during a sync.
- A connection too slow to move one page in 30 seconds never syncs metadata.
- Background tabs run timers late, so the limit and the announcements can take up to a minute longer.
- A failed save in another tab isn't counted here (as at sign-out).
- After a token refresh failed for want of a network, Supabase repeats that failure for up to a minute. So "Can't reach the server" can last that long once back online.
- Where answers come later than the next keystroke, changes are on their way the whole time. After a second of that the rail says "Syncing…", as the header does, until an answer comes before the next keystroke or the typing pauses. For a fast typist, a round trip of 100 to 200 ms can be enough. Found while building; whether to accept it is the maintainer's decision, still open.
- "Syncing…" can still flash when someone types right after a rename, if a keystroke is on its way during the extra read (§3).
- A hidden tab that the browser slows down may not mark documents as stuck, because each late check looks like waking from sleep. Shown again, it can say "Syncing…" for up to 30 seconds first. It never says "All changes synced" wrongly.
- A tab from before this version that holds the upload lock doesn't hear the new request to upload. A document closed right after typing can then show as waiting until that tab's next round, up to 30 seconds later.
- Changes the server won't take for now stay counted until that is settled: an owner's document edited offline and then trashed, or an app that is outdated. The rail doesn't say "All changes synced" meanwhile.

## Tests (each written first, and seen to fail)

- **`packages/sync`, waiting documents:** each cause counts once; `touch`, rejected creates and set-aside edits don't; metadata and content are told apart.
- **`packages/sync`, worker:** one failure stays `working`, two are `failing`, a success clears it; the retry after 5 seconds; offline failures; `paused`; a second tab hears the state on starting, after each run and after a takeover, and still hears `paused` after 3 minutes; a sync that works ends the pause; silence becomes `unknown`; a hung push and a hung pull are given up, the lock is released on `stop`, and a late answer writes nothing.
- **`apps/web`, unit:** every row of the table in §3 and its order; singular and plural; the open document's rules; the 30 seconds and what restarts them; at most one read a second.
- **`apps/web`, components:** the one-second delay; collapsed, with keyboard and press; the badge, and "Not saved" over it; the transport passes the signal on, and tells an unreachable server from a refused session.
- **Playwright (`sync-status.e2e.ts`):** offline, rename one document and edit another, see "Offline · 2 documents waiting" and two badges, go online and see "All changes synced" and none; Supabase blocked with the browser online shows "Can't reach the server" in two tabs, and clears in both; typing online, where answers come before the next keystroke, never shows "Syncing…" in the same tab's rail. At least 10 runs alongside others.
- The typing guard still passes.

## Changes to other documents

- **Design system §5:** the words count documents; the "Can't reach the server" and "Not syncing" rail states; the "Waiting" badge.
- **`GLOSSARY.md`:** "Waiting document".
- **Sync worker design:** the state, the retry, the time limit, and what starts and ends a pause.
- **Slice plan:** 5.2's row.

## Left to the builder

Names, file layout, the message format, how the once-a-second read is done, and the badge's exact styling.

## Maintainer actions

None: no migration, dependency, Dexie version or document schema change.
