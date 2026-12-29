# Sync Status Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The rail always says how syncing stands and how many documents are waiting, the same in every tab, and waiting documents are marked in the lists.

**Architecture:** `packages/sync` answers which documents wait and how the worker's syncs are going; the worker shares the latter between tabs. In `apps/web`, one object per tab outside React combines those with the browser, the session and the open documents into one snapshot. The rail and the lists read it through `useSyncExternalStore`.

**Tech Stack:** Dexie, `BroadcastChannel`, React, Vitest with `fake-indexeddb`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-29-sync-status-design.md`

## Global Constraints

- Branch: `feat/sync-status`. No new dependency, Postgres migration, Dexie version or document schema change. Never touch `production`.
- Times, in ms: request limit 30 000; retry 5 000; announce 60 000; health expires 180 000; stuck 30 000; startup 30 000; "Syncing…" delay 1 000; at most one read each 1 000. Each is an option with that default, so tests can shorten it.
- Copy, exactly: "All changes synced", "Your changes are synced", "Syncing…", "Offline", "Not syncing", "Can't reach the server", "changes saved on this device", "1 document waiting", "2 documents waiting", badge "Waiting". Parts join with " · ".
- Dexie data is never copied into Zustand or TanStack Query. Only `packages/editor/src/persistence.ts` touches `y-dexie`'s tables.
- Styling: ply classes from `PLY.md` and theme variables only. Never a color without words.
- Tests wait for results, never for a length of time. Fake timers stall `fake-indexeddb`: use short options instead. Every test is seen to fail before its code is written.
- `pnpm test` needs `pnpm supabase start`.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **A laptop wakes from sleep, still "online".** Nothing should look stuck just because time passed (Task 5).
2. **The syncing tab closes while the server is down.** The next tab keeps "Can't reach the server" until its own sync works (Task 3).
3. **A document closed right after typing, online.** It shows as syncing, never as stuck at once (Tasks 4, 5).
4. **A document deleted forever offline.** It is counted, though no row can show it (Tasks 1, 5).
5. **The app is upgraded in another tab.** The status stops reading the database (Task 5).

---

### Task 1: Which documents are waiting

**Files:**

- Create: `packages/sync/src/waiting.ts`, `packages/sync/src/waiting.test.ts`
- Modify: `packages/sync/src/at-risk.ts`, `packages/sync/src/index.ts`, `packages/sync/src/index.test.ts`

**Interfaces (produced, exported from `@coauthor/sync`):**

```ts
export type WaitingDocument = {
  documentId: Uuid;
  /** Its waiting outbox entries, oldest first; `userState.touch` never. */
  mutationIds: Uuid[];
  /** Its content and comments with changes the server isn't known to have. */
  content: Pick<WaitingContent, 'kind' | 'last'>[];
  /** Open, with an edit that failed to save on this device. */
  unsaved: boolean;
};
export function waitingDocuments(
  db: LocalDatabase,
  options?: { unsaved?: readonly Uuid[] },
): Promise<WaitingDocument[]>;
/** Reads now, then after changes, in this tab or another, at most once every `everyMs`. */
export function watchWaitingDocuments(
  db: LocalDatabase,
  onChange: (documents: WaitingDocument[]) => void,
  onError: (error: unknown) => void,
  options?: { unsaved?: () => readonly Uuid[]; everyMs?: number },
): { readAgain(): void; stop(): void };
```

- [ ] **Step 1: Write the failing tests** in `waiting.test.ts`, with the fixtures of `at-risk.test.ts`:
  - `is empty when the server has everything`
  - `tells a waiting rename from waiting content`: a renamed document has one `mutationIds` and `content: []`; one written with `writeContent` has the opposite; one with both appears once with both.
  - `tells content from comments`: `kind` for each.
  - `lists an open document with unsaved edits`: `unsaved: true`; an ID with no row is left out.
  - `leaves out a document that was only opened` (`recordOpened`)
  - `leaves out a rejected create, whatever else waits in it`
  - `leaves out rejected changes and set-aside edits` (`seedRejectedChange`, `seedRefusedEdits`)
  - `lists a document deleted forever`, but not one whose create was never sent.
  - `watch reports now and after a rename, content and an upload` (`markAllUploaded`)
  - `watch reads at most once every everyMs`: `everyMs: 200`, ten renames in a row; assert at most 3 reports, and that the last has the final state. Count reports, not time.
  - `watch ignores other databases`: a write to a second database brings no report before a later write to the first does.
  - `watch goes quiet when the database closes`: no `onError`. Another failing read calls `onError` once and ends it.
  - `stop ends it`
- [ ] **Step 2: See them fail.** `pnpm --filter @coauthor/sync exec vitest run src/waiting.test.ts`. Expected: FAIL, no module `./waiting`.
- [ ] **Step 3: Implement.** Move the shared rules out of `documentsAtRisk` (entries without `touch`, waiting content, rejected creates, unsaved, a missing row and its never-sent create) into one internal function in `waiting.ts` that both call inside their transaction. `documentsAtRisk`'s result doesn't change. Keep reading tables whole (WebKit). For the watch, subscribe to `Dexie.on('storagemutated')` and act on parts whose key starts with `idb://${db.name}/` (checked 2026-12-29: it fires for `y-dexie`'s writes too). A change during the pause brings one read at its end.
- [ ] **Step 4: Export** the functions and the type, and add both functions to `FUNCTIONS` in `index.test.ts`.
- [ ] **Step 5: See everything pass.** `pnpm --filter @coauthor/sync test`. Expected: PASS, with `at-risk.test.ts` unchanged.
- [ ] **Step 6: Commit** `feat(sync): list the documents waiting to sync (5.2)`

### Task 2: A time limit on sync requests

**Files:**

- Create: `packages/sync/src/time-limit.ts`, `packages/sync/src/time-limit.test.ts`
- Modify: `packages/sync/src/transport.ts`, `packages/sync/src/worker.ts`, `apps/web/src/sync/supabase-transport.ts`
- Test: `packages/sync/src/worker.test.ts`, `apps/web/src/sync/supabase-transport.test.ts`

**Interfaces (produced):**

```ts
// transport.ts
export type SyncTransport = {
  push(batch: PushBatch, signal?: AbortSignal): Promise<PushResults>;
  pull(cursor: number, limit: number, signal?: AbortSignal): Promise<PullResponse>;
};
// time-limit.ts, internal to the package
export class SyncTimeoutError extends Error {}
export function withTimeLimit(transport: SyncTransport, ms: number): SyncTransport;
// SyncWorkerOptions gains
requestTimeoutMs?: number; // default 30 000
```

- [ ] **Step 1: Write the failing tests.**
  - `time-limit.test.ts`: `a request that never answers rejects with SyncTimeoutError and aborts its signal`, for push and pull; `an answer in time passes through, and its signal is never aborted`; `a transport that ignores the signal is still given up`; `a late rejection is not unhandled`.
  - `worker.test.ts`, with `requestTimeoutMs: 50`: `a hung push is given up, and its batch goes out again` (first push never settles; the next `syncNow` pushes the same `mutation_id`s and empties the outbox); `a late answer writes nothing` (open the first push's gate after the limit with a different title; the row keeps the later result); `a hung pull doesn't keep stop waiting` (`stop()` resolves, and a second worker on the same locks then pulls).
  - `supabase-transport.test.ts`: `the signal reaches the request` (the fake `rpc` result gets an `abortSignal` spy); `an unreachable server is a plain error, not SyncAuthError` (`getSession` answers `{ data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) }`; `rpc` isn't called).
- [ ] **Step 2: See them fail.** `pnpm --filter @coauthor/sync exec vitest run src/time-limit.test.ts src/worker.test.ts` and `pnpm --filter @coauthor/web exec vitest run src/sync/supabase-transport.test.ts`.
- [ ] **Step 3: Implement.** The worker wraps the transport it is given, once. Each call races the transport against its timer, so the time spent getting the session counts. The Supabase transport asks through `askSession` (`share-link/ask-session.ts`): `'none'` throws `SyncAuthError`, `'unreachable'` a plain `Error`. It passes the signal with `.abortSignal(signal)` when there is one.
- [ ] **Step 4: See them pass**, then `pnpm typecheck` (`packages/db-tests` has its own transport).
- [ ] **Step 5: Commit** `fix(sync): give up a sync request after 30 seconds (5.2)`

### Task 3: How syncing is going, in every tab

**Files:**

- Create: `packages/sync/src/health.ts` (the messages and their parsing)
- Modify: `packages/sync/src/worker.ts`, `packages/sync/src/index.ts`
- Test: `packages/sync/src/worker.test.ts`

**Interfaces (produced):**

```ts
export type SyncHealth = 'unknown' | 'working' | 'failing' | 'paused';
// SyncWorker gains
readonly health: SyncHealth;
/** Called after each change of `health`; returns the unsubscribe function. */
onHealthChange(listener: () => void): () => void;
// SyncWorkerOptions gains
retryMs?: number; // default 5 000
announceMs?: number; // default 60 000
healthExpiryMs?: number; // default 180 000
```

Messages on the existing channel: `'sync-now'` as today, `{ type: 'health', health }`, `{ type: 'ask-health' }`. Anything else is ignored.

- [ ] **Step 1: Write the failing tests**, in `describe('health')`:
  - `is unknown, then working after a sync`
  - `one failure changes nothing; the retry's failure makes it failing`: `intervalMs: NEVER`, `retryMs: 20`; exactly two attempts, then none until `syncNow`.
  - `a first failure from unknown stays unknown`
  - `a success makes it working again, and a later single failure doesn't show`
  - `failures while offline don't count`: stub `navigator` with `onLine: false`; two failed `syncNow`s leave it `working`, and no retry runs.
  - `a refused session is paused, and isn't retried`; the same while offline leaves `health` alone.
  - `a sync that works ends the pause`: paused, then an `online` event whose run works; an outbox write pushes without `syncNow`.
  - `a run after signing out, or a change of user mid-run, changes nothing`
  - `another tab hears it on starting, and after each run`: the second worker starts once the first is `failing`, with `announceMs: NEVER`.
  - `another tab still hears paused after the expiry`: `announceMs: 20`, `healthExpiryMs: 200`; wait for 15 announcements on a `BroadcastChannel` the test opens, asserting `paused` at each.
  - `silence makes it unknown`: `announceMs: NEVER`, `healthExpiryMs: 50`.
  - `the tab that takes over keeps failing until its own sync works`
  - `without BroadcastChannel, the other tab stays unknown`
  - `stop ends the retry, the announcements and the expiry`
- [ ] **Step 2: See them fail.** `pnpm --filter @coauthor/sync exec vitest run src/worker.test.ts`
- [ ] **Step 3: Implement.** `runOnce` reports success, failure or nothing. Consecutive failures count from 0 when the lock is taken and after a success; the first schedules a `'background'` run after `retryMs`, which any run that starts first cancels. A successful run sets `paused = false`. Only the lock holder posts, and only the others run the expiry.
- [ ] **Step 4: Export** `SyncHealth`. See the package pass: `pnpm --filter @coauthor/sync test`.
- [ ] **Step 5: Commit** `feat(sync): every tab knows how syncing is going (5.2)`

### Task 4: What the open documents' connections say

**Files:**

- Modify: `apps/web/src/content/content-manager.ts`, `apps/web/src/test/fake-content.ts`
- Test: `apps/web/src/content/content-manager.live.test.ts`, `apps/web/src/test/fake-content.test.ts`

**Interfaces (produced, on `ContentManager`):**

```ts
/** The documents a screen in this tab has open, with their connections. */
openDocuments(): OpenDocument[];
/** Called when `openDocuments` may have changed; returns the unsubscribe function. */
onOpenChange(listener: () => void): () => void;

export type OpenDocument = {
  documentId: Uuid;
  content: ConnectionState;
  comments: ConnectionState;
};
```

- [ ] **Step 1: Write the failing tests:** `lists a document from its first lease to its last release, with its states`; `tells listeners about opening, releasing, each connection change, pause, resume and closeAll`; `a document open only for a background upload, or lingering after its release, isn't listed`; and the first for the fake too.
- [ ] **Step 2: See them fail.** `pnpm --filter @coauthor/web exec vitest run src/content/content-manager.live.test.ts src/test/fake-content.test.ts`
- [ ] **Step 3: Implement:** entries with `leases > 0`, their states from `shownState`. Mirror it in the fake.
- [ ] **Step 4: See them pass. Commit** `feat(web): the content manager lists its open documents (5.2)`

### Task 5: The status itself

**Files:**

- Create in `apps/web/src/sync/`: `sync-rules.ts` (pure), `sync-status.ts` (the source), `use-sync-status.ts`, and a test for each of the first two
- Create: `apps/web/src/test/fake-sync-status.ts`
- Modify: `apps/web/src/router.ts`, `apps/web/src/main.tsx`, `apps/web/src/upgrade/stop-on-upgrade.ts` and its test, `apps/web/src/test/render-app.tsx`

**Interfaces:**

- Consumes: `watchWaitingDocuments`, `WaitingDocument`, `SyncHealth`, `SyncWorker.health` and `onHealthChange`, `openDocuments` and `onOpenChange`, `unsavedDocuments` and `onUnsavedChange`.
- Produces:

```ts
// sync-rules.ts
export type SyncKind =
  | 'signed-out' // no session
  | 'offline'
  | 'not-syncing'
  | 'unreachable'
  | 'waiting' // something is stuck
  | 'syncing'
  | 'synced'
  | 'own-synced'; // nothing waits, but how syncing goes isn't known
export type SyncStatus = { kind: SyncKind; counted: ReadonlySet<Uuid> };
export function judge(
  waiting: WaitingDocument,
  open: OpenDocument | undefined,
): 'in' | 'disconnected' | 'waiting';
export function syncStatus(facts: {
  hasSession: boolean | null;
  online: boolean;
  health: SyncHealth | 'none'; // 'none': no worker
  /** `null` until the first read. */
  waiting: ReadonlySet<Uuid> | null;
  stuck: ReadonlySet<Uuid>;
  /** The app opened less than 30 seconds ago. */
  starting: boolean;
}): SyncStatus;
// sync-status.ts
export type SyncStatusSource = {
  subscribe(listener: () => void): () => void;
  /** The same object until something in it changes. */
  getSnapshot(): SyncStatus;
};
export function createSyncStatus(options: {
  db: LocalDatabase;
  worker: Pick<SyncWorker, 'health' | 'onHealthChange'> | null;
  content: ContentManager;
  sessionStatus: SessionStatusStore;
  events?: EventTarget; // default window
  stuckMs?: number;
  startingMs?: number;
  everyMs?: number;
}): SyncStatusSource & { stop(): void };
// use-sync-status.ts
export function useSyncStatus(): SyncStatus;
// RouterContext gains `syncStatus: SyncStatusSource`; stopOnUpgrade's parts gain `syncStatus: { stop(): void }`.
// fake-sync-status.ts; `renderApp` returns it as `syncStatus`
export function fakeSyncStatus(): SyncStatusSource & {
  /** Starts as `{ kind: 'synced', counted: new Set() }`. */
  set(kind: SyncKind, counted?: readonly Uuid[]): void;
};
```

- [ ] **Step 1: Write the failing tests for the rules.** `syncStatus`, a `test.each` row for each, where `a` waits and `b` is stuck too:

| Facts (others: session, online, `working`, nothing waiting, not starting) | Kind          | Counted |
| ------------------------------------------------------------------------- | ------------- | ------- |
| no session, offline, `a` and `b`                                          | `signed-out`  | both    |
| `hasSession: null`                                                        | `synced`      | none    |
| offline, `failing`, `a` and `b`                                           | `offline`     | both    |
| `paused`, `a`                                                             | `not-syncing` | `a`     |
| `none`                                                                    | `not-syncing` | none    |
| `failing`, `a`                                                            | `unreachable` | `a`     |
| `a`, and `b` stuck                                                        | `waiting`     | `b`     |
| `a`                                                                       | `syncing`     | none    |
| `waiting: null`                                                           | `syncing`     | none    |
| `unknown`, starting                                                       | `syncing`     | none    |
| `unknown`, not starting                                                   | `own-synced`  | none    |
| `unknown`, not starting, `a`                                              | `syncing`     | none    |
| nothing                                                                   | `synced`      | none    |

`judge`: not open → `waiting`; any `mutationIds` → `waiting`, whatever the connection; only content waiting, on a connection that is `connected`, writable, synced and with `unsyncedChanges` 0 → `in`; the same read-only → `waiting`; content in but comments waiting on an unsynced connection → `waiting`; the waiting kind's connection `offline` or `unavailable` → `disconnected`; `unsaved` needs both connections in.

- [ ] **Step 2: Write the failing tests for the source**, with a real test database, the fake content manager and a fake worker (`stuckMs: 100` unless said):
  - `a rename shows as syncing, then stuck, then synced once pushed`
  - `an edit starts the 30 seconds again`: `stuckMs: 400`; write content every 100 ms, eight times; `waiting` is never seen until the writes stop, and then is.
  - `coming back online starts them again`: with one stuck, go `offline` and wait until it is counted, then dispatch `online`; the next kind is `syncing`, not `waiting`.
  - `waking from sleep starts them again`: spy on `Date.now` to jump an hour before the check runs; the next kind is `syncing`, and `waiting` follows after `stuckMs`.
  - `a document open here and saved doesn't count; losing its connection counts it at once`: `stuckMs: 60_000`.
  - `a document closed right after typing is syncing, not stuck`: `stuckMs: 60_000`.
  - `a document deleted forever is counted`
  - `a failed save is noticed without a database change` (`setUnsaved`)
  - `the snapshot stays the same object when nothing changed`
  - `after stop, nothing is read`: spy on `db.transaction`; a rename brings no call from the source.
  - `stopOnUpgrade stops the status`
- [ ] **Step 3: See them fail.** `pnpm --filter @coauthor/web exec vitest run src/sync src/upgrade`
- [ ] **Step 4: Implement.** Judged `in` documents aren't waiting; `disconnected` ones are stuck at once. For the rest, keep per document when it was first seen waiting with the same `mutationIds` and `last` numbers. One timer runs to the earliest deadline (stuck or starting). If it fires more than 10 seconds late, the device slept or the tab was throttled: every document's time starts again. A failed read is logged once with `console.warn` and leaves the last status.
- [ ] **Step 5: Wire it** in `main.tsx` after `startSync`, before `createAppRouter`, and into `stopOnUpgrade`, `renderApp` and `RouterContext`.
- [ ] **Step 6: See them pass**, then `pnpm typecheck`. **Commit** `feat(web): work out the sync status of the app (5.2)`

### Task 6: The rail's status line

**Files:**

- Create in `apps/web/src/shell/`: `sync-words.ts`, `use-shown-status.ts`, `SyncStatusLine.tsx`, `SyncStatusLine.css`, and tests for `sync-words` and `SyncStatusLine`
- Modify: `apps/web/src/shell/Rail.tsx`, `apps/web/src/shell/StatusLine.tsx` (its comment), `apps/web/src/auth/SignInAgainNotice.tsx`, `apps/web/src/editor/DocumentStatus.tsx`
- Test: `apps/web/src/shell/AppShell.test.tsx`; `DocumentStatus.test.tsx` passes unchanged

**Interfaces:**

- Consumes: `useSyncStatus`, `SyncKind`, `fakeSyncStatus`.
- Produces:

```ts
// use-shown-status.ts, moved out of DocumentStatus.tsx, which re-exports the types
export type StatusTone = 'success' | 'syncing' | 'warning';
export type Status = { text: string; tone: StatusTone };
/** `fromEmpty`: "Syncing…" also waits its second when nothing shows yet. */
export function useShownStatus(
  status: Status | null,
  options?: { fromEmpty?: boolean },
): Status | null;
// sync-words.ts
export function syncWords(kind: Exclude<SyncKind, 'signed-out'>, count: number): Status;
export function documentsWaiting(count: number): string; // '1 document waiting'
// SyncStatusLine.tsx
export function SyncStatusLine({ collapsed }: { collapsed: boolean }): ReactNode;
// SignInAgainNotice gains `waiting: number`
```

- [ ] **Step 1: Write the failing tests.**
  - `syncWords`, as `[kind, count, text, tone]`: `offline` 2 "Offline · 2 documents waiting" warning; `offline` 1 "Offline · 1 document waiting"; `offline` 0 "Offline · changes saved on this device"; `not-syncing` 2 and 0 "Not syncing · 2 documents waiting", "Not syncing"; `unreachable` 2 and 0 "Can't reach the server · 2 documents waiting", "Can't reach the server"; `waiting` 2 "2 documents waiting" warning; `syncing` "Syncing…" syncing; `synced` "All changes synced" success; `own-synced` "Your changes are synced" success.
  - `SyncStatusLine`: `names the state in words, with the tone for its icon`; `"Syncing…" waits a second, from synced and from nothing`; `a warning shows at once`; `collapsed, a "Sync status" button outside the status region opens and closes the words` (`aria-expanded`, `data-expanded`; the words are in the region either way); `expanded, there is no button`.
  - `AppShell`: change the notice test: `status.textContent` starts as "All changes synced"; with no session and two counted, it holds today's sentence and "2 documents waiting." and the "Sign in again" link, and nothing else; collapsed, the link is still there and the "Sync status" button isn't.
- [ ] **Step 2: See them fail.** `pnpm --filter @coauthor/web exec vitest run src/shell src/editor/DocumentStatus.test.tsx`
- [ ] **Step 3: Implement.** `useShownStatus` compares `text` and `tone`, not identity, so a new object with the same words neither re-renders forever nor restarts the second. The region is the existing `StatusLine`, always mounted. Icons as in `DocumentStatus`. The collapsed words use the rail's tooltip rules (`Rail.css`), so Escape hides them on hover; pressed open, they stay until pressed again. The button is at least 44 px. The spin stops under `prefers-reduced-motion`.
- [ ] **Step 4: See them pass**, with `shell-css.test.ts`.
- [ ] **Step 5: Look at it** in the running app: expanded, collapsed, tablet width and the phone drawer, dark and light, offline with two renames waiting.
- [ ] **Step 6: Commit** `feat(web): the rail says how syncing stands (5.2)`

### Task 7: The "Waiting" badge

**Files:**

- Create: `apps/web/src/documents/WaitingBadge.tsx`, `apps/web/src/documents/WaitingBadge.css`, `apps/web/src/documents/WaitingRows.test.tsx`
- Modify: `apps/web/src/documents/DocumentList.tsx`, `apps/web/src/documents/DocumentListPage.tsx`

**Interfaces:** consumes `useSyncStatus().counted`; `DocumentList` gains `waiting: ReadonlySet<Uuid>`; `WaitingBadge()` takes no props.

- [ ] **Step 1: Write the failing tests**, with `renderApp`: `a counted document's row says it is waiting to sync` (text "Waiting to sync", of which " to sync" is `sr-only`; no button); `other rows don't`; `"Not saved" takes the slot when both apply`; `the badge goes when the document is no longer counted`; `it shows in Trash and on a phone`.
- [ ] **Step 2: See them fail.** `pnpm --filter @coauthor/web exec vitest run src/documents`
- [ ] **Step 3: Implement:** `CloudOff` at 14 px, `--co-warning`, aligned with the title as `NotSavedBadge` is. A click on it opens the document, as on the rest of the row (`.item-row-badge` sits above the row's link, so give this one `pointer-events: none`).
- [ ] **Step 4: See them pass. Commit** `feat(web): mark the documents waiting to sync in lists (5.2)`

### Task 8: Browser tests and documents

**Files:**

- Create: `apps/web/e2e/sync-status.e2e.ts`
- Modify: `apps/web/playwright.config.ts` (add it to every browser's list that has `background-upload.e2e.ts`), `apps/web/e2e/app.ts`, `apps/web/e2e/access-changes.e2e.ts`
- Modify: `GLOSSARY.md`, the design system, sync worker and sync status designs, and the slice plan

- [ ] **Step 1: Scope the existing locators.** The rail now says "Offline · changes saved on this device" too, so `getByText` finds two. Add to `app.ts`, and use `documentStatus` in `offlineSwitch` and `access-changes.e2e.ts`:

```ts
/** The open document's status line. */
export const documentStatus = (page: Page) => page.locator('.document-status');
/** The rail's status line. */
export const railStatus = (page: Page) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('status');
```

- [ ] **Step 2: Write the browser tests:**
  - `offline changes are counted and marked, and clear once back online`: two documents, "All changes synced"; offline, rename one and type in the other, go to the list; `railStatus` has "Offline · 2 documents waiting" and both rows "Waiting"; online, "All changes synced" and no badge.
  - `every tab says the server can't be reached`: two pages of one context; `context.route(/\/rest\/v1\//, (route) => route.abort())`, then rename in the second; both rails say "Can't reach the server · 1 document waiting"; after `unroute`, both say "All changes synced".
  - `typing online never shows "Syncing…" in the rail`: record `railStatus`'s texts with a `MutationObserver` (as `recordHereNow` does) while typing for longer than the one-second delay, until the header says "Saved"; none is "Syncing…". The recording must also catch "Offline …" afterwards, to prove it works.
- [ ] **Step 3: Run them 10 times alongside others.** `pnpm --filter @coauthor/web exec playwright test sync-status background-upload --repeat-each=10`. Expected: all pass. Find the cause of any failure.
- [ ] **Step 4: Run what the change touches:** `playwright test access-changes background-upload sign-out refused-edits rejected-changes sync-tabs old-tabs comments-typing paste-typing lists trash`. The typing guards still pass.
- [ ] **Step 5: Update the documents:**
  - `GLOSSARY.md`, Sync: "**Waiting document**: A document with a change made on this device that the server isn't known to have. Rejected changes and set-aside edits are not waiting. _Avoid_: pending, unsynced document".
  - Design system §5: words that count documents; "Not syncing", "Can't reach the server" and "Your changes are synced" for the rail; the "Waiting" badge.
  - Sync worker design: health, the retry, the time limit, what starts and ends a pause.
  - Sync status design, under §1 "Stuck": the time also starts again after the device sleeps. Under "Known limits": after a token refresh failed for want of a network, Supabase repeats that failure for up to a minute, so "Can't reach the server" can last that long once back online.
  - Slice plan, 5.2: **Done**, with the design's path and anything left.
- [ ] **Step 6: Run everything:** `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`. Expected: all pass, no new warnings.
- [ ] **Step 7: Commit** `test(web): sync status in the browser, and its documents (5.2)`. Ask the maintainer before pushing.
