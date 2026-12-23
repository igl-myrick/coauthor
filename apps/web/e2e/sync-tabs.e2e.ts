// Task 5.1 end to end: one tab per browser syncs metadata, chosen by a browser lock, and another
// takes over when it closes (spec §6.1). Unit tests cover this with a fake lock; these use the
// browser's own.
import { randomBytes } from 'node:crypto';
import { createConfirmedUser, localProject } from '@coauthor/server/local-stack';
import { expect, test, type Page, type Request, type Response } from '@playwright/test';
import { createDocument, signIn } from './app';
import type { TestUser } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;
// Well under the 30-second interval.
const PROMPTLY = 10_000;
// A page's first load, as in signIn: the development build loads its files one by one.
const FIRST_LOAD = 20_000;
const SYNC_LOCK = 'coauthor-sync:coauthor';
const PUSH = '/rest/v1/rpc/apply_mutations';
const PULL = '/rest/v1/rpc/pull_changes';

const newTitle = (name: string) => `${name} ${randomBytes(4).toString('hex')}`;

const rowLink = (page: Page, title: string) =>
  page.getByRole('list', { name: 'All documents' }).getByRole('link', { name: title, exact: true });

/**
 * A user of this test's own. The other tests' users collect documents, and Playwright's WebKit on
 * Windows takes about 15 ms to save or read each one, so a first sync could take over 10 seconds.
 */
async function newUser(): Promise<TestUser> {
  const user = {
    email: `e2e-${randomBytes(6).toString('hex')}@example.com`,
    password: randomBytes(18).toString('base64url'),
    displayName: 'Tabs E2E',
  };
  await createConfirmedUser(localProject(), user);
  return user;
}

/** The sync requests this tab sends, by RPC name. The list grows as they go out. */
function syncRequests(page: Page): string[] {
  const names: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === 'POST' && (pathname === PUSH || pathname === PULL)) {
      names.push(pathname.slice(pathname.lastIndexOf('/') + 1));
    }
  });
  return names;
}

/** Whether this request sends a change that names `title`. */
const sends = (request: Request, title: string) =>
  new URL(request.url()).pathname === PUSH && request.postData()?.includes(title) === true;

/** The server's answer to this tab sending a change that names `title`. */
function sent(page: Page, title: string, timeout: number): Promise<Response> {
  return page.waitForResponse((response) => sends(response.request(), title), { timeout });
}

/**
 * Turns off this tab's slow timers, the worker's 30-second interval among them, so a sync in it
 * can only come from something asking for one. Call it before the page loads.
 */
async function withoutInterval(page: Page): Promise<void> {
  await page.addInitScript((slow) => {
    const original = window.setInterval.bind(window);
    window.setInterval = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
      (delay ?? 0) >= slow ? 0 : original(handler, delay, ...args)) as typeof window.setInterval;
  }, PROMPTLY);
}

/** Waits until one tab holds the sync lock and one other waits for it. */
async function expectWaiting(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async (name) => {
        const { held = [], pending = [] } = await navigator.locks.query();
        const count = (locks: LockInfo[]) => locks.filter((lock) => lock.name === name).length;
        return { held: count(held), pending: count(pending) };
      }, SYNC_LOCK),
    )
    .toEqual({ held: 1, pending: 1 });
}

test('another tab takes over when the syncing tab closes mid-send', async ({ browser }) => {
  test.setTimeout(150_000);
  const user = await newUser();
  const [sentByFirst, takenOver] = [newTitle('First tab'), newTitle('Taken over')];
  const context = await browser.newContext();
  const otherDevice = await browser.newContext();
  try {
    // The first tab has the lock before the second opens.
    const first = await context.newPage();
    await signIn(first, user);
    const second = await context.newPage();
    const secondRequests = syncRequests(second);
    await second.goto('/');
    await expectWaiting(second);

    // The first tab sends what the second writes. Which tab matters here, not how soon: the wait
    // includes opening the document's page.
    const firstSends = sent(first, sentByFirst, ONE_SYNC);
    await createDocument(second, sentByFirst);
    expect((await firstSends).ok()).toBe(true);
    expect(secondRequests).toEqual([]);

    // The first tab's next send never gets an answer. Anything still on its way for the first
    // document goes through.
    await first.route(`**${PUSH}`, async (route) => {
      if (!sends(route.request(), takenOver)) await route.continue();
    });
    // Back to the list first: from a document's page, the title could be typed into that
    // document's field just before the new one opens.
    await second
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'All documents', exact: true })
      .click();
    await expect(rowLink(second, sentByFirst)).toBeVisible();
    const held = first.waitForRequest((request) => sends(request, takenOver), {
      timeout: ONE_SYNC,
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
    await signIn(device, user);
    await expect(rowLink(device, takenOver)).toBeVisible({ timeout: ONE_SYNC });
  } finally {
    await context.close();
    await otherDevice.close();
  }
});

// Task 4.6 fixed this: the first pull could wait up to 30 seconds for the other tab's interval.
// Supabase also announces a sign-in to the other tabs, which can start the same sync, so this
// checks the result, not which of the two caused it. "a link opened in a second tab" in
// share-links.e2e.ts covers the request between tabs on its own.
test("signing in beside another tab doesn't wait for the interval", async ({ browser }) => {
  test.setTimeout(150_000);
  const user = await newUser();
  const title = newTitle('First pull');
  const otherDevice = await browser.newContext();
  const context = await browser.newContext();
  try {
    // The user has a document, made on another device.
    const device = await otherDevice.newPage();
    await signIn(device, user);
    const deviceSends = sent(device, title, ONE_SYNC);
    await createDocument(device, title);
    expect((await deviceSends).ok()).toBe(true);

    // Two tabs, both signed out. The first has the lock, and won't sync unless asked: on a slow
    // run, its interval could bring the document and hide a sign-in that no longer asks.
    const first = await context.newPage();
    await withoutInterval(first);
    const firstRequests = syncRequests(first);
    await first.goto('/');
    await expect(first.getByLabel('Email')).toBeVisible({ timeout: FIRST_LOAD });
    const second = await context.newPage();
    const secondRequests = syncRequests(second);
    await second.goto('/');
    // Until the form shows, the app is still redirecting, and signIn's own load can cut into that.
    await expect(second.getByLabel('Email')).toBeVisible({ timeout: FIRST_LOAD });
    await expectWaiting(second);

    await signIn(second, user);
    await expect(rowLink(second, title)).toBeVisible({ timeout: PROMPTLY });
    // The tab with the lock fetched it.
    expect(firstRequests).toContain('pull_changes');
    expect(secondRequests).toEqual([]);
  } finally {
    await otherDevice.close();
    await context.close();
  }
});
