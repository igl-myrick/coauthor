# One sync worker per origin, in real browsers (task 5.1): design

Status: approved by the maintainer · 2026-12-23

"The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. **(call)** marks a decision the author made, not the maintainer.

## Intent

Only one tab per origin syncs metadata, and another takes over when it closes (spec §6.1). Task 1.5 built this and 4.6 fixed the slow first pull after sign-in, but the takeover is only tested with a fake lock. This task proves both in real browsers.

## Goals

- While one tab holds the sync lock, it sends the other tab's changes, and the other tab sends nothing.
- When that tab closes, even in the middle of sending, the other sends the change promptly. Nothing is stranded.
- Signing in in a tab without the lock shows an existing document within 10 seconds, not 30.

## Non-goals

- Changes to the app or `packages/sync`. If a test finds a bug, stop and tell the maintainer.
- Testing 4.6's request between tabs on its own: `share-links.e2e.ts` ("a link opened in a second tab…") does. Supabase also announces a sign-in to other tabs, which can start the same sync, so the sign-in test here proves the result, not which of the two caused it.
- Offline cases (5.6), background content upload (5.8).

## Approaches

|               | Approach                                                | Trade-off                                                                  |
| ------------- | ------------------------------------------------------- | -------------------------------------------------------------------------- |
| **A. Chosen** | **Watch each tab's sync requests** and the browser lock | Shows which tab synced, with no app change.                                |
| B. Rejected   | Check only what's on screen                             | Can't tell which tab synced; both tabs syncing at once would pass.         |
| C. Rejected   | Expose the worker's state to the tests                  | Direct, but changes the app for a test, and the worker could misreport it. |

## Design

`apps/web/e2e/sync-tabs.e2e.ts`, two tests:

1. **Another tab takes over.** Two tabs of one signed-in browser; the first holds the lock and the second waits for it. A document created in the second is sent by the first. The first's next send is held unanswered and the tab is closed. The second sends that change within 10 seconds, and a separate browser context that signs in shows the document.
2. **First pull after sign-in.** Two tabs on the sign-in page; the first holds the lock. The first tab's 30-second timer is off, so only the sign-in can start its sync. Signing in in the second shows a document that already existed within 10 seconds.

Which tab holds the lock is read from the browser with `navigator.locks.query()`.

**(call)** Runs in Chromium, Firefox and WebKit: each has its own Web Locks implementation.

**(call)** Closing the first tab mid-send, rather than idle: that is where a takeover bug would lose someone's change.

## Done when

- Both tests pass 10 times in each browser alongside other test files.
- The first test fails with the lock broken on purpose, and with the takeover broken on purpose. The second fails when signing in no longer asks for a sync.
- The definition of done in `CLAUDE.md` passes, and 5.1's row in the slice plan says so.
