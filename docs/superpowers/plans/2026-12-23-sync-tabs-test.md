# Two-tab sync tests (5.1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove in real browsers that one tab syncs at a time, that another takes over when it closes, and that signing in beside another tab doesn't wait for the 30-second interval.

**Architecture:** One new Playwright file. It records each tab's sync requests to see which tab is syncing, and reads the browser's own lock list to know who holds the lock. No app code changes.

**Tech Stack:** Playwright, Web Locks.

**Spec:** `docs/superpowers/specs/2026-12-23-sync-tabs-test-design.md`

## Global Constraints

- Touch only `apps/web/e2e/sync-tabs.e2e.ts`, `apps/web/playwright.config.ts`, and 5.1's row in the slice plan. If a test finds an app bug, stop and tell the maintainer.
- No fixed pauses. "Sent nothing" is checked only after the other tab is seen sending.
- Prompt means within 10 seconds; the worker's interval is 30.
- No dependency, no migration.
- Branch `test/sync-tabs` (exists, holds the design). Local Supabase must be running.

## Review Focus

1. **The tab closes while a change is on its way** → the change still reaches the server. Pinned in Task 1.
2. **Both tabs sync at once** → must fail the test, even though the screen looks right. Pinned in Task 1 (`second` sends nothing) and its first deliberate break.
3. **A late request about the first document is caught by the hold** → it must go through, or the first tab gets stuck before the change under test. Pinned in Task 1 (the hold matches the second title only).
4. **The second tab gets the lock first** → the test would prove nothing. Pinned in both tasks (`expectWaiting`).

---

### Task 1: Another tab takes over

**Files:**

- Create: `apps/web/e2e/sync-tabs.e2e.ts`
- Modify: `apps/web/playwright.config.ts` (add `'sync-tabs.e2e.ts'` to `testMatch` of `chromium`, `firefox` and `webkit`; not `webkit-phone`)

**Interfaces:**

- Consumes, from `./app`: `signIn(page, user)`, `createDocument(page, title)`; from `./users`: `readUsers()`.
- Produces, in the same file for Task 2:
  - `const PROMPTLY = 10_000`, `const ONE_SYNC = 45_000`
  - `syncRequests(page: Page): string[]`: a live list of the page's `POST`s to `/rest/v1/rpc/apply_mutations` and `/rest/v1/rpc/pull_changes`, by RPC name, from `page.on('request')`
  - `sent(page: Page, title: string, timeout: number): Promise<Response>`: `page.waitForResponse` for an `apply_mutations` `POST` whose `postData()` includes `title`
  - `expectWaiting(page: Page): Promise<void>`: polls `navigator.locks.query()` until the lock named `coauthor-sync:coauthor` has 1 holder and 1 waiter
  - `rowLink(page: Page, title: string): Locator`: the link named `title` in the list named `All documents`

- [ ] **Step 1: Write the helpers and the test**

```ts
test('another tab takes over when the syncing tab closes mid-send', async ({ browser }) => {
  test.setTimeout(150_000);
  const { ana } = readUsers();
  const [sentByFirst, takenOver] = [newTitle('First tab'), newTitle('Taken over')];
  const context = await browser.newContext();
  const otherDevice = await browser.newContext();
  try {
    const first = await context.newPage();
    await signIn(first, ana);
    const second = await context.newPage();
    const secondRequests = syncRequests(second);
    await second.goto('/');
    await expectWaiting(second);

    // The first tab sends what the second writes.
    const firstSends = sent(first, sentByFirst, PROMPTLY);
    await createDocument(second, sentByFirst);
    expect((await firstSends).ok()).toBe(true);
    expect(secondRequests).toEqual([]);

    // The first tab's next send never gets an answer. Anything still on its way for the first
    // document goes through.
    let hold: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (hold = resolve));
    await first.route('**/rest/v1/rpc/apply_mutations', async (route) => {
      if (route.request().postData()?.includes(takenOver) === true) hold();
      else await route.continue();
    });
    await createDocument(second, takenOver);
    await held;
    expect(secondRequests).toEqual([]);

    const secondSends = sent(second, takenOver, PROMPTLY);
    await first.close();
    expect((await secondSends).ok()).toBe(true);
    await expect.poll(() => secondRequests).toContain('pull_changes');

    // The server has it: another device shows it.
    const device = await otherDevice.newPage();
    await signIn(device, ana);
    await expect(rowLink(device, takenOver)).toBeVisible({ timeout: ONE_SYNC });
  } finally {
    await context.close();
    await otherDevice.close();
  }
});
```

`newTitle(name)` appends `randomBytes(4).toString('hex')`, as the other files do.

- [ ] **Step 2: Run it**

Run: `pnpm --filter @coauthor/web exec playwright test sync-tabs`
Expected: 3 passed (chromium, firefox, webkit).

- [ ] **Step 3: Break the lock on purpose.** In `packages/sync/src/worker.ts`, make the name passed to `locks.request` unique per worker (append `crypto.randomUUID()`), and drop the `expectWaiting` line for this run.

Run: the same command with `--project chromium`.
Expected: FAIL at `expect(secondRequests).toEqual([])`, or earlier because the first tab doesn't send.

- [ ] **Step 4: Break the takeover on purpose.** Undo step 3. In the same `locks.request` call, replace `{ signal: abort.signal }` with `{ ifAvailable: true }` and return `undefined` when the callback's lock is `null`, so a worker that finds the lock taken gives up. Drop `expectWaiting` for this run too.

Run: the same command.
Expected: FAIL at `await secondSends` (10-second timeout).

- [ ] **Step 5: Undo both.** `git restore packages/sync/src/worker.ts`, put `expectWaiting` back, rerun step 2. Expected: 3 passed, and `git status` shows only this task's two files.

- [ ] **Step 6: Commit.** `test(web): another tab takes over syncing when one closes`

### Task 2: First pull after sign-in

**Files:**

- Modify: `apps/web/e2e/sync-tabs.e2e.ts`
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (5.1's row)

**Interfaces:**

- Consumes: Task 1's helpers.

- [ ] **Step 1: Write the test**

`test("signing in beside another tab doesn't wait for the interval", …)`, 150-second timeout:

1. In its own context, Ana signs in and creates a document. Await `sent(page, title, ONE_SYNC)`, set up before `createDocument`, then close that context.
2. In a new context, `first.goto('/')` and wait for its `Email` field. Open `second`, record both tabs with `syncRequests`, `second.goto('/')`, wait for its `Email` field, then `expectWaiting(second)`.
3. `await signIn(second, ana)`, then:

```ts
await expect(rowLink(second, title)).toBeVisible({ timeout: PROMPTLY });
// The tab holding the lock fetched it.
expect(firstRequests).toContain('pull_changes');
expect(secondRequests).toEqual([]);
```

Say in a comment that Supabase's own announcement of the sign-in can also start this sync, and that `share-links.e2e.ts` covers the request between tabs on its own.

- [ ] **Step 2: Run it.** `pnpm --filter @coauthor/web exec playwright test sync-tabs`. Expected: 6 passed.

- [ ] **Step 3: Run it repeatedly, alongside others**

Run: `pnpm --filter @coauthor/web exec playwright test sync-tabs share-links lists --repeat-each 10 --workers 4`
Expected: all pass, no retries. Investigate any failure; don't rerun until it passes.

- [ ] **Step 4: Update 5.1's row.** Append, with the actual date: **Done 2026-12-23:** two-tab tests in Chromium, Firefox and WebKit (`apps/web/e2e/sync-tabs.e2e.ts`), including a tab closed mid-send. Design: `docs/superpowers/specs/2026-12-23-sync-tabs-test-design.md`.

- [ ] **Step 5: Definition of done.** `pnpm typecheck && pnpm lint && pnpm test`, then `pnpm format:check` and `pnpm test:e2e`. Expected: all pass.

- [ ] **Step 6: Commit.** `test(web): the first pull after signing in beside another tab` and `docs: slice plan after the two-tab sync tests`
