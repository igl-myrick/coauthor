# Offline end-to-end tests (task 5.6): design

Status: approved by the maintainer · 2026-12-29

"The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. **(call)** marks a decision the author made, not the maintainer.

## Intent

Milestone 5 is done when the offline cases in spec §10 pass in a browser. Four of them have no test. The task also takes the leftovers from 5.3: two warnings nobody has explained, live tests that fail when two runs share a database, and noisy test output.

One task and one pull request (maintainer, 2026-12-29).

## Goals

- Every offline case in spec §10 has a browser test, except account deletion (7.x).
- Each of the two warnings has a known cause, and is either fixed or no longer logged when it is expected.
- Two runs of the live tests at once on one local Supabase don't disturb each other.
- `pnpm test` prints none of the three known kinds of noise.

## Non-goals

- Account deletion, the PWA (5.5) and the desktop app.
- Loading or reloading the app offline: that needs the PWA. The tests load each page's code before going offline.
- Repeating 5.3's tests of a lowered role, which cover that case in Chromium.

**A failure even if it works:** a warning silenced without knowing its cause, or a test that would also pass if the app did nothing.

## Approaches

|               | Approach                                                    | Trade-off                                                                               |
| ------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **A. Chosen** | **A new file**, one test per case, in all three browsers    | Each case fails on its own. Each test signs in and waits for syncs, so CI takes longer. |
| B. Rejected   | Add the cases to `trash.e2e.ts` and `access-changes.e2e.ts` | Less setup, but both run only in Chromium, and the trash test is already long.          |
| C. Rejected   | One long test of everything                                 | Fastest, but one failure hides the cases after it.                                      |

## The browser tests

`apps/web/e2e/offline.e2e.ts`, in Chromium, Firefox and WebKit: going offline and local storage behave differently in each.

**The scene for tests 1 to 3.** Ana shares two documents with Ben as an editor. He opens both, goes offline, adds a line to each, and leaves one open and the other closed: open and closed documents upload through different code. Ana acts in the app, not in the database, and Ben comes back only once her device has nothing left to send (its outbox is empty). Her rail isn't enough: it reads what waits once a second, so it can still say "All changes synced" from before. Ben back too early would still be an editor, and his lines would rightly upload.

He stays on the open document when he comes back. His list is checked in a second tab, opened then.

1. **Edits survive trash, then restore.** Ana moves both to Trash. Ben comes back online while they are there: his open document says "Moved to trash by" Ana, both leave his list, and his lines are still on his device but not on the server. Ana restores both. His lines reach her in both, without him opening the closed one. The app closes the open document while it is in Trash and opens it again by itself, so this covers reopening, not one unbroken connection.
2. **Edits are discarded after "Delete forever".** Ana trashes both and deletes them forever. Ben comes back: the open document says it isn't on this device, both leave his list, and neither line is stored on his device any more.
3. **A revoked person's edits never land.** Ana revokes Ben's access to both. He comes back: both documents leave his device, with both lines. She then shares them with him again. He adds a new line to each; she gets it, and never the offline ones. A new line arriving proves that everything his device had to send came before it.
4. **The owner reads a trashed document offline.** Ana goes offline, moves a document to Trash and opens it there. Its text shows, it is read-only and marked as in Trash. Back online, it is still in Trash: reading did not restore it.

What is stored on a device is read with `whereSaved` in `app.ts`.

**Shared setup.** `refused-edits.e2e.ts` and `background-upload.e2e.ts` each set up "Ana shares a document with Ben, he has it open". That part moves to `app.ts`, and all three files use it. What those two files test doesn't change.

**(call)** Each test makes its own two people, as `newUser` in `app.ts` advises: the run's shared users collect documents, which slows WebKit. `newUser` gets a display name to use: today everyone it makes is "E2E user", so Ana and Ben couldn't be told apart in the share dialog.

**If a test finds a bug in the app:** stop and tell the maintainer before fixing it.

## The warnings

For each: reproduce it first, then decide. Neither message is removed as a whole.

1. **"Recording what the server has of document … failed AbortError"** (`content-manager.ts`), seen in Firefox's background upload tests, and "Uploading changes in closed documents failed AbortError" (`background-upload.ts`). Likely cause, not confirmed: the browser cancels a write while a tab closes. The change then only stays marked as waiting, which is harmless. `waiting.ts` already ignores `AbortError`. Compare with a version from before 5.3, to see whether it is older. If confirmed, stop logging it only when the page is going away; an `AbortError` at any other time, such as on a full device, is still logged. **Found:** confirmed. Every timed one came 22 to 75 ms before the page was gone, once the test had begun closing its browser context, and before any page event. So the page can't be asked whether it is closing: the warning waits a second instead, which only a page that stays open reaches (`warn-unless-closing.ts`). The "Uploading…" one didn't appear in these runs, and is treated the same.
2. **"Resetting document … to the server's version failed … changed on this device meanwhile"** (`reset-refused.ts`). The reset stops on purpose when something changed, and tries again later. Find what changed in the runs that log it. If it was a real edit or Yjs's own cleanup, which the code expects, the stop is not a failure and isn't logged as one, but it is still retried as now. If nothing should have changed, it is a bug. **Found:** once in 40 runs of `refused-edits`, while its closed-document and Trash tests were running; every test passed. With logging added to say what had changed, it didn't come back in 40 more runs of those two, so the code is as it was and the cause is still open. One to check, from reading the code only: recording what the server has can change `lastOwn` in `contentStamp` without any edit, which a reset would take for one.

If either turns out to be a bug, show the maintainer the cause before fixing it.

**(call)** If a warning can't be reproduced in 30 runs of the tests that logged it, leave the code alone and record that in the slice plan.

## Live tests that share a database

Two tests, not one, make the access check fail by revoking `collab_access` for the whole database: "unavailable, then retried" in `content-connection.live.test.ts`, and "presence returns after an unavailable retry" in `content-manager.live.test.ts`. Instead, the test's own server refuses with `unavailable`, through an extension added to it, as `holdAdmission` does. The server itself doesn't change. That a real database failure gives `unavailable` stays covered by `server.test.ts` ("a database failure refuses as unavailable, and is logged").

Each run's setup also sets the `collab_server` password on the shared database, so two runs starting together might collide there. Not seen yet. **(call)** If it happens, the setup tries again; that is test code, and in scope. **Found:** it didn't in five double runs, so nothing was added.

## Test output

Measured on 2026-12-29 in the web unit tests, and for `y-dexie` in all three packages that use it:

| Message                                            | Times | Where                                                            | Change                                                                                                                                                                 |
| -------------------------------------------------- | ----- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useRouter must be used inside a <RouterProvider>` | 693   | Mostly `DocumentScreen.test.tsx`                                 | Those tests render inside a router.                                                                                                                                    |
| `Y.Doc … was destroyed`                            | 718   | `apps/web` (476), `packages/editor` (137), `packages/sync` (105) | Vitest drops exactly this line (`onConsoleLog`) in all three; `packages/sync` gets its first Vitest config for it. It comes from `y-dexie`, and says nothing is wrong. |
| `Cannot update a component … while rendering`      | 2     | `DocumentScreen.test.tsx` and `DocumentRoute.test.tsx`           | A fault in the app: `ContentEditor` reports unreadable content while rendering. It reports it just after instead.                                                      |

The editor must still be read-only from its first moment when content can't be read (ADR 0004).

## Order

The browser tests come first, then each leftover, each in its own commit. No new dependency, migration or schema change.

## Left to the builder

Names and shape of the shared setup, how the warnings are reproduced, and the wording of code comments.

## Done when

- Each browser test passes 10 times in each browser alongside other test files.
- Each fails when what it checks is broken on purpose: for test 1, content cleared on trash; for 2 and 3, content kept on removal, and for 3 also the server accepting a revoked person; for 4, the trashed document editable.
- `refused-edits` and `background-upload` pass 10 times in the browsers they run in.
- Two runs of the web app's live tests at once pass 5 times in a row.
- **(call)** The local sign-in limit isn't changed. **Found:** it doesn't get in the way: 45 sign-ins in a row all worked.
- The three messages above are gone from `pnpm test`.
- The CI browser jobs stay well within their 30 minutes; the added time is reported.
- The definition of done in `CLAUDE.md` passes, and 5.6's row in the slice plan says what was found and what is left.
