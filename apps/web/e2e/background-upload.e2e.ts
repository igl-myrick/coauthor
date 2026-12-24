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
import { collabConnection, comment, createDocument, editorOf, shareWith, signIn } from './app';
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

/** Opens the document from the list. */
async function openFromList(page: Page, title: string): Promise<void> {
  await page
    .getByRole('list', { name: 'All documents' })
    .getByRole('link', { name: title })
    .click({ timeout: ONE_SYNC });
}

/** Ana has a document open that Ben may edit; he has it open too, with everything saved. */
async function withBen(browser: Browser, run: (scene: Scene) => Promise<void>): Promise<void> {
  const { ana, ben } = readUsers();
  const title = `Background upload ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const contextB = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  try {
    const collabB = await collabConnection(contextB);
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
      goOffline: async () => {
        await contextB.setOffline(true);
        await collabB.cut();
        await expect(pageB.getByText('Offline · changes saved on this device')).toBeVisible();
      },
      goOnline: async () => {
        collabB.restore();
        await contextB.setOffline(false);
      },
    });
  } finally {
    await contextA.close();
    await contextB.close();
  }
}

/** Adds a line at the end of the document. */
async function addLine(page: Page, editor: Locator, line: string): Promise<void> {
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(line);
  await expect(editor).toContainText(line);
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

/** Whether this browser has saved `text`, put in at once, as part of a document's content. */
function savedOnDevice(page: Page, text: string): Promise<boolean> {
  return page.evaluate(async (wanted) => {
    const result = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(request.error ?? new Error('reading the database failed'));
        };
      });
    const db = await result(indexedDB.open('coauthor'));
    try {
      // y-dexie's table of saved changes: `UPDATES_TABLE` in packages/editor/src/persistence.ts.
      const store = db.transaction('$contents.doc_updates').objectStore('$contents.doc_updates');
      const rows = (await result(store.getAll())) as { u: Uint8Array }[];
      return rows.some(({ u }) => new TextDecoder('latin1').decode(u).includes(wanted));
    } finally {
      db.close();
    }
  }, text);
}

test('edits and a comment made offline upload after the document is closed', async ({
  browser,
}) => {
  await withBen(browser, async (scene) => {
    const { pageA, pageB, editorA, editorB, title, goOffline, goOnline } = scene;
    await goOffline();
    await addLine(pageB, editorB, 'Written offline');
    await comment(pageB, editorB, 'Written offline', 'Made offline');
    await pageB
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'All documents', exact: true })
      .click();
    await expect(pageB.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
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
    await expect.poll(() => savedOnDevice(pageB, 'Left behind')).toBe(true);
    await pageB.close();
    await expect(editorA).not.toContainText('Left behind');

    await goOnline();
    await expect(editorA).toContainText('Left behind', { timeout: ONE_SYNC });
  });
});
