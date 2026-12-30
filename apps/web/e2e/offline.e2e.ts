// Task 5.6: what becomes of edits made offline when the document is trashed, deleted forever or
// no longer shared meanwhile (spec §10), and reading a trashed document offline. Ben edits two
// documents offline and leaves one open and one closed: the two upload through different code.
import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  addLine,
  chooseAction,
  confirmAction,
  createDocument,
  editorOf,
  goToList,
  newUser,
  openFromList,
  openList,
  rowLink,
  shareWith,
  waitUntilSent,
  whereSaved,
  withSharedDocument,
  type SharedScene,
} from './app';
import type { TestUser } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

// Each test signs in and waits for several syncs.
test.setTimeout(300_000);

const newTitle = (name: string) => `${name} ${randomBytes(3).toString('hex')}`;

/** A document, and the line Ben added to it offline. */
type Edited = { title: string; line: string };

type Scene = SharedScene & {
  ana: TestUser;
  ben: TestUser;
  /** The one Ben still has open. */
  open: Edited;
  closed: Edited;
};

/** Ana has shared two documents with Ben, and he has gone offline and added a line to each. */
async function withBenOffline(
  browser: Browser,
  run: (scene: Scene) => Promise<void>,
): Promise<void> {
  const [ana, ben] = [await newUser('Ana Offline'), await newUser('Ben Offline')];
  const closed = { title: newTitle('Closed'), line: 'Offline, then closed' };
  const open = { title: newTitle('Open'), line: 'Offline, and still open' };
  const options = { ana, ben, title: closed.title, text: 'Line from Ana' };
  await withSharedDocument(browser, options, async (scene) => {
    const { pageA, pageB, networkB } = scene;
    await openList(pageA, 'All documents');
    await createDocument(pageA, open.title);
    await editorOf(pageA, open.title).click();
    await pageA.keyboard.type('Line from Ana');
    await shareWith(pageA, open.title, ben, 'editor');
    await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    // Opened while online, so that its text is on his device.
    await goToList(pageB);
    await openFromList(pageB, open.title);
    await expect(editorOf(pageB, open.title)).toContainText('Line from Ana', { timeout: ONE_SYNC });
    await expect(pageB.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    await networkB.goOffline(pageB);
    for (const { title, line } of [closed, open]) {
      await goToList(pageB);
      await openFromList(pageB, title);
      await addLine(pageB, editorOf(pageB, title), line);
      await expect.poll(() => whereSaved(pageB, line)).toBe('on this device');
    }
    await run({ ...scene, ana, ben, open, closed });
  });
}

/** Opens the list in `page`, and checks that it has none of `titles`. */
async function expectNotListed(page: Page, titles: string[]): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.document-list')).toHaveAttribute('aria-busy', 'false', {
    timeout: 20_000,
  });
  for (const title of titles) await expect(rowLink(page, title)).toHaveCount(0);
}

test('edits made offline survive Trash, and arrive once restored', async ({ browser }) => {
  await withBenOffline(browser, async (scene) => {
    const { pageA, pageB, contextB, networkB, ana, open, closed } = scene;
    await openList(pageA, 'All documents');
    for (const { title } of [open, closed]) await confirmAction(pageA, title, 'Move to trash');
    await waitUntilSent(pageA);

    await networkB.goOnline();
    await expect(
      pageB.getByRole('heading', { level: 1, name: `Moved to trash by ${ana.displayName}` }),
    ).toBeVisible({ timeout: ONE_SYNC });
    await expectNotListed(await contextB.newPage(), [open.title, closed.title]);
    for (const { line } of [open, closed]) {
      expect(await whereSaved(pageB, line)).toBe('on this device');
    }

    await openList(pageA, 'Trash');
    for (const { title } of [open, closed]) {
      await chooseAction(pageA, title, 'Restore');
      await expect(rowLink(pageA, title)).toHaveCount(0);
    }
    // Ben opens nothing: the closed document's line has to come from the background upload.
    for (const { title, line } of [open, closed]) {
      await openList(pageA, 'All documents');
      await openFromList(pageA, title);
      await expect(editorOf(pageA, title)).toContainText(line, { timeout: ONE_SYNC });
    }
    await expect(editorOf(pageB, open.title)).toContainText(open.line, { timeout: ONE_SYNC });
  });
});

test('edits made offline are discarded once the document is deleted forever', async ({
  browser,
}) => {
  await withBenOffline(browser, async (scene) => {
    const { pageA, pageB, contextB, networkB, open, closed } = scene;
    await openList(pageA, 'All documents');
    for (const { title } of [open, closed]) await confirmAction(pageA, title, 'Move to trash');
    await openList(pageA, 'Trash');
    for (const { title } of [open, closed]) await confirmAction(pageA, title, 'Delete forever');
    await waitUntilSent(pageA);

    await networkB.goOnline();
    await expect(pageB.getByText("This document isn't on this device.")).toBeVisible({
      timeout: ONE_SYNC,
    });
    await expectNotListed(await contextB.newPage(), [open.title, closed.title]);
    for (const { line } of [open, closed]) {
      await expect.poll(() => whereSaved(pageB, line), { timeout: ONE_SYNC }).toBe('nowhere');
    }
  });
});
