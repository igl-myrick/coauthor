// Task 5.8 end to end: changes made offline upload after their document is closed, without anyone
// opening it, and nobody sees the person there. Unit tests cover the uploader with fake locks and
// events; these use the browser's own.
import { randomBytes } from 'node:crypto';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  addLine,
  comment,
  createDocument,
  editorOf,
  goToList,
  offlineSwitch,
  openFromList,
  shareWith,
  signIn,
  whereSaved,
} from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

// Each test signs in two people and waits for a sync or two.
test.setTimeout(180_000);

type Scene = {
  contextB: BrowserContext;
  pageA: Page;
  pageB: Page;
  editorA: Locator;
  editorB: Locator;
  title: string;
  /** Takes Ben offline, and waits until his open document says so. */
  goOffline: () => Promise<void>;
  /** Brings him back. */
  goOnline: () => Promise<void>;
};

const benIsHere = (page: Page) =>
  page.getByRole('img', { name: `Here now: ${readUsers().ben.displayName}`, exact: true });

/** Ana has a document open that Ben may edit; he has it open too, with everything saved. */
async function withBen(browser: Browser, run: (scene: Scene) => Promise<void>): Promise<void> {
  const { ana, ben } = readUsers();
  const title = `Background upload ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const contextB = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  try {
    const networkB = await offlineSwitch(contextB);
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    const editorA = editorOf(pageA, title);
    await editorA.click();
    await pageA.keyboard.type('Line from Ana');
    await shareWith(pageA, title, ben, 'editor');
    await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    await signIn(pageB, ben);
    await openFromList(pageB, title);
    const editorB = editorOf(pageB, title);
    await expect(editorB).toContainText('Line from Ana', { timeout: ONE_SYNC });
    await expect(pageB.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });
    await expect(benIsHere(pageA)).toBeVisible({ timeout: ONE_SYNC });

    await run({
      contextB,
      pageA,
      pageB,
      editorA,
      editorB,
      title,
      goOffline: () => networkB.goOffline(pageB),
      goOnline: networkB.goOnline,
    });
  } finally {
    await contextA.close();
    await contextB.close();
  }
}

/** Records, from now on, everyone this page shows as having the document open. */
async function recordHereNow(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { hereNow: seen });
    new MutationObserver(() => {
      for (const image of document.querySelectorAll('[role="img"][aria-label^="Here now"]')) {
        seen.push(image.getAttribute('aria-label') ?? '');
      }
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-label'],
    });
  });
  return () => page.evaluate(() => (window as unknown as { hereNow: string[] }).hereNow);
}

test('edits and a comment made offline upload after the document is closed', async ({
  browser,
}) => {
  await withBen(browser, async (scene) => {
    const { pageA, pageB, editorA, editorB, title, goOffline, goOnline } = scene;
    await goOffline();
    await addLine(pageB, editorB, 'Written offline');
    await comment(pageB, editorB, 'Written offline', 'Made offline');
    await goToList(pageB);
    // Presence outlives a lost connection by a few seconds. Seen before he went offline.
    await expect(benIsHere(pageA)).toHaveCount(0, { timeout: ONE_SYNC });
    await expect(editorA).not.toContainText('Written offline');

    const hereNow = await recordHereNow(pageA);
    await goOnline();
    await expect(editorA).toContainText('Written offline', { timeout: ONE_SYNC });
    const highlight = editorA.locator('.comment-highlight');
    await expect(highlight).toHaveText('Written offline', { timeout: ONE_SYNC });
    await highlight.click();
    await expect(pageA.locator('.thread-card').getByRole('article')).toContainText('Made offline');
    expect(await hereNow()).toEqual([]);

    // The recording does notice him, once he opens the document himself.
    await openFromList(pageB, title);
    await expect(benIsHere(pageA)).toBeVisible({ timeout: ONE_SYNC });
    expect(await hereNow()).toContain(`Here now: ${readUsers().ben.displayName}`);
  });
});

test('another tab uploads what a closed tab left', async ({ browser }) => {
  await withBen(browser, async (scene) => {
    const { contextB, pageB, editorA, editorB, title, goOffline, goOnline } = scene;
    // Either tab may be the one that uploads: if it is the first, the second takes over.
    const second = await contextB.newPage();
    await second.goto('/');
    await expect(
      second.getByRole('list', { name: 'All documents' }).getByRole('link', { name: title }),
    ).toBeVisible({ timeout: ONE_SYNC });

    await goOffline();
    await addLine(pageB, editorB, 'Left behind');
    // Saving goes on after the page shows the text; closing the tab sooner could lose it.
    await expect.poll(() => whereSaved(pageB, 'Left behind')).not.toBe('nowhere');
    await pageB.close();
    await expect(editorA).not.toContainText('Left behind');

    await goOnline();
    await expect(editorA).toContainText('Left behind', { timeout: ONE_SYNC });
  });
});
