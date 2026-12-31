# Saving on a full device: findings

**Task:** 5.13 of the [slice plan](2026-12-04-v1-slice-plan-design.md). **Date:** 2026-12-30. **Versions:** Dexie 4.4.7, `y-dexie` 4.4.0, Playwright 1.65.2.

**Question:** what does a full device do to the local database, and does it reach the fault in Dexie's cache of live queries?

**Method:** a throwaway page ran the app's own `LocalDatabase` and `attachPersistence` in Playwright's browsers. Another database filled the browser's storage limit (lowered to 20 MB in Chromium and 10 MB in Firefox; WebKit's own 1 GB). Then documents were edited, room was made, and they were edited again.

## What happens

| Browser  | How a save fails                                                                                                                                                                    | That tab, once there is room           |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Chromium | The request succeeds, then the transaction aborts with `QuotaExceededError`                                                                                                         | Works                                  |
| Firefox  | The same. The next write transaction on that connection then allows only deletions, so an `add` in it throws `InvalidStateError`, even if there is room by then (`IDBDatabase.cpp`) | Works from the write after that        |
| WebKit   | The request itself fails with `QuotaExceededError`; the transaction doesn't abort by itself                                                                                         | Broken until a reload (fault 1, below) |

In all three, the failed edit is not saved, and that document's later edits can't be read back from the device. That is 5.16.

### Fault 1: Dexie's cache of live queries

When a request to add a row numbered by the database fails, Dexie 4.4.7 puts `null` in its cache. From then on, every live query of that table fails in that tab, and every write to it throws an uncaught error. Our only such table is the one `y-dexie` keeps all documents' updates in, so one failed edit affected every document in the tab:

- edits from other tabs stopped arriving;
- no document could be opened;
- other open documents reported a failed save, though theirs worked.

Dexie [fixed it](https://github.com/dexie/Dexie.js/commit/cd75b12c830096c9e83a69d1aa68166d76bbb899) on 2026-10-25, after 4.4.7, which is still the latest release.

### Fault 2: `y-dexie` ignores the failure

Content that is stored together with its row (`saveContent`, for a copy or an import, and `replaceContent`) goes in through a second request. `y-dexie` doesn't check whether it failed. When only that request fails, the transaction commits, and the document is stored **empty** without an error. Found by reading its source and shown with a simulated failure, not with a full device.

## Decision (maintainer, 2026-12-30)

A guard of our own, `rejectFailedAdd` in `persistence.ts`: a failed request to add an update rejects, below Dexie's cache and `y-dexie`. The first fault can't happen, and the second now rolls the transaction back.

| Approach                 | Why not                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| Wait for Dexie's release | No date, and it doesn't fix the second fault                                                 |
| Patch Dexie with pnpm    | A dependency change, over several built copies of Dexie, and it doesn't fix the second fault |
| Turn off Dexie's cache   | Affects every live query in the app; not tried                                               |

With the guard, the WebKit run with full storage was repeated: afterwards documents opened, and another tab's edits arrived.

## For 5.16

- In Firefox, one failed retry doesn't mean the device is still full. It must keep trying.
- The error's name differs between browsers (`AbortError`, `InvalidStateError`, `QuotaExceededError`), so it can't tell whether the device is full.
- While the device is full, a document not yet on it can't be opened, as its row can't be added.

## Not checked

Real Safari, and a disk that is itself full: only the browser's own limit was reached.
