// Task 5.1 end to end: one tab per browser syncs metadata, chosen by a browser lock, and another
// takes over when it closes (spec §6.1). Unit tests cover this with a fake lock; these use the
// browser's own.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page, type Response } from '@playwright/test';
import { createDocument, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;
// Well under the 30-second interval.
const PROMPTLY = 10_000;
const SYNC_LOCK = 'coauthor-sync:coauthor';
const PUSH = '/rest/v1/rpc/apply_mutations';
const PULL = '/rest/v1/rpc/pull_changes';

const newTitle = (name: string) => `${name} ${randomBytes(4).toString('hex')}`;

const rowLink = (page: Page, title: string) =>
  page.getByRole('list', { name: 'All documents' }).getByRole('link', { name: title, exact: true });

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

/** The server's answer to this tab sending a change that names `title`. */
function sent(page: Page, title: string, timeout: number): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === PUSH &&
      response.request().postData()?.includes(title) === true,
    { timeout },
  );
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
  const { ana } = readUsers();
  const [sentByFirst, takenOver] = [newTitle('First tab'), newTitle('Taken over')];
  const context = await browser.newContext();
  const otherDevice = await browser.newContext();
  try {
    // The first tab has the lock before the second opens.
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
    await first.route(`**${PUSH}`, async (route) => {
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
