// Task 5.2 end to end: the rail says how syncing stands, and lists mark the documents that wait
// (sync status design). Unit tests cover the rules with fake locks, clocks and connections; these
// use the browser's own.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  addLine,
  createDocument,
  documentStatus,
  editorOf,
  goToList,
  newUser,
  offlineSwitch,
  openFromList,
  railStatus,
  rowLink,
  signIn,
} from './app';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

// Each test signs in and waits for a sync or two.
test.setTimeout(180_000);

const newTitle = (name: string) => `${name} ${randomBytes(3).toString('hex')}`;

/** Waits until the rail says that everything is on the server. */
const expectAllSynced = (page: Page) =>
  expect(railStatus(page)).toHaveText('All changes synced', { timeout: ONE_SYNC });

/** The "Waiting" badge in a document's row. */
const waitingBadge = (page: Page, title: string) =>
  page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: title, exact: true }) })
    .getByText('Waiting to sync', { exact: true });

/** Renames the open document, saved at once (leaving the field saves). */
async function rename(page: Page, title: string): Promise<void> {
  const field = page.getByRole('textbox', { name: 'Title', exact: true });
  await field.fill(title);
  await field.press('Tab');
}

/** Records, from now on, everything the rail's status line says. */
async function recordRailStatus(page: Page): Promise<() => Promise<string[]>> {
  await railStatus(page).evaluate((status) => {
    const seen: string[] = [];
    Object.assign(window, { railStatus: seen });
    new MutationObserver(() => {
      seen.push(status.textContent ?? '');
    }).observe(status, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { railStatus: string[] }).railStatus);
}

test('offline changes are counted and marked, and clear once back online', async ({
  context,
  page,
}) => {
  const network = await offlineSwitch(context);
  const before = newTitle('Renamed');
  const renamed = `${before} offline`;
  const edited = newTitle('Edited');
  await signIn(page, await newUser());
  await createDocument(page, before);
  await expect(documentStatus(page)).toHaveText('Saved', { timeout: ONE_SYNC });
  await goToList(page);
  await createDocument(page, edited);
  await expect(documentStatus(page)).toHaveText('Saved', { timeout: ONE_SYNC });
  await expectAllSynced(page);

  await network.goOffline(page);
  await expect(railStatus(page)).toHaveText('Offline · changes saved on this device');
  await addLine(page, editorOf(page, edited), 'Written offline');
  await goToList(page);
  await openFromList(page, before);
  await rename(page, renamed);
  await goToList(page);
  await expect(railStatus(page)).toHaveText('Offline · 2 documents waiting');
  await expect(waitingBadge(page, renamed)).toBeVisible();
  await expect(waitingBadge(page, edited)).toBeVisible();

  // The badge is only words: a click on it goes to the link that covers the row. Forced, because
  // Playwright otherwise refuses to click where another element takes the click.
  await waitingBadge(page, edited).click({ force: true });
  await expect(editorOf(page, edited)).toContainText('Written offline');
  await goToList(page);
  await expect(waitingBadge(page, edited)).toBeVisible();

  await network.goOnline();
  await expectAllSynced(page);
  await expect(waitingBadge(page, renamed)).toHaveCount(0);
  await expect(waitingBadge(page, edited)).toHaveCount(0);
});

test("every tab says the server can't be reached", async ({ context, page }) => {
  const title = newTitle('Unreachable');
  await signIn(page, await newUser());
  await createDocument(page, title);
  await expect(documentStatus(page)).toHaveText('Saved', { timeout: ONE_SYNC });
  await goToList(page);
  const second = await context.newPage();
  await second.goto('/');
  await openFromList(second, title);
  await expect(documentStatus(second)).toHaveText('Saved', { timeout: ONE_SYNC });
  await expectAllSynced(page);
  await expectAllSynced(second);

  // The browser itself stays online, and so does the collaboration server.
  const requests = /\/rest\/v1\//;
  await context.route(requests, (route) => route.abort());
  await rename(second, `${title} renamed`);
  // The count can follow the first words by up to a second.
  for (const tab of [page, second]) {
    await expect(railStatus(tab)).toHaveText("Can't reach the server · 1 document waiting", {
      timeout: ONE_SYNC,
    });
  }

  await context.unroute(requests);
  await expectAllSynced(page);
  await expectAllSynced(second);
});

// Answers from this computer come before the next keystroke; on a slow connection it does show.
test('typing online never shows "Syncing…" in the rail when answers come quickly', async ({
  context,
  page,
}) => {
  const title = newTitle('Typing');
  await signIn(page, await newUser());
  await createDocument(page, title);
  await expect(documentStatus(page)).toHaveText('Saved', { timeout: ONE_SYNC });
  // The rail reads what waits once a second, so on a busy computer it can still say "All changes
  // synced" from before the title, which is then on its way while we type. A new page has read it.
  await goToList(page);
  await expect(rowLink(page, title)).toBeVisible();
  await page.reload();
  await expectAllSynced(page);
  await openFromList(page, title);
  await expect(documentStatus(page)).toHaveText('Saved', { timeout: ONE_SYNC });
  await expectAllSynced(page);

  const said = await recordRailStatus(page);
  const editor = editorOf(page, title);
  const text = 'Typed for longer than the second that "Syncing…" waits.';
  await editor.click();
  // About 4 seconds of typing.
  await page.keyboard.type(text, { delay: 75 });
  await expect(editor).toContainText(text);
  await expect(documentStatus(page)).toHaveText('Saved', { timeout: ONE_SYNC });
  expect(await said()).not.toContain('Syncing…');

  // The recording does notice a change. Not `offlineSwitch`: it passes the socket's messages
  // through the test, so on a busy computer answers take long enough for an honest "Syncing…".
  await context.setOffline(true);
  await expect(railStatus(page)).toHaveText(/^Offline · /);
  expect((await said()).filter((words) => words.startsWith('Offline · '))).not.toEqual([]);
});
