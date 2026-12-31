// Task 5.6: what becomes of edits made offline when the document is trashed, deleted forever or
// no longer shared meanwhile (spec §10), and reading a trashed document offline. Ben edits two
// documents offline and leaves one open and one closed: the two upload through different code.
import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  SAVED_HERE,
  addLine,
  chooseAction,
  closeShareDialog,
  confirmAction,
  createDocument,
  editorOf,
  goToList,
  newUser,
  offlineSwitch,
  openFromList,
  openList,
  rowLink,
  shareWith,
  signIn,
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
type Edited = { id: string; title: string; line: string };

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
  const closed = { id: '', title: newTitle('Closed'), line: 'Offline, then closed' };
  const open = { id: '', title: newTitle('Open'), line: 'Offline, and still open' };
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
    for (const edited of [closed, open]) {
      const { title, line } = edited;
      await goToList(pageB);
      await openFromList(pageB, title);
      await addLine(pageB, editorOf(pageB, title), line);
      edited.id = new URL(pageB.url()).pathname.split('/').at(-1) ?? '';
      await expect
        .poll(() => whereSaved(pageB, line), { timeout: SAVED_HERE })
        .toBe('on this device');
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

    // Nor has the server taken them: Ana's trashed documents don't have them.
    for (const { title, line } of [open, closed]) {
      await openList(pageA, 'Trash');
      await rowLink(pageA, title).click();
      await expect(editorOf(pageA, title)).toContainText('Line from Ana');
      await expect(editorOf(pageA, title)).not.toContainText(line);
    }

    await openList(pageA, 'Trash');
    for (const { title } of [open, closed]) {
      await chooseAction(pageA, title, 'Restore');
      await expect(rowLink(pageA, title)).toHaveCount(0, { timeout: SAVED_HERE });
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
    await expect(
      pageB.getByRole('heading', { name: 'You no longer have access to this document' }),
    ).toBeVisible({
      timeout: ONE_SYNC,
    });
    await expectNotListed(await contextB.newPage(), [open.title, closed.title]);
    for (const { line } of [open, closed]) {
      await expect.poll(() => whereSaved(pageB, line), { timeout: ONE_SYNC }).toBe('nowhere');
    }
  });
});

/** Ana takes away Ben's access to one of her documents. */
async function revoke(page: Page, title: string, person: TestUser): Promise<void> {
  await goToList(page);
  await openFromList(page, title);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Share "${title}"` });
  const more = dialog.getByRole('button', { name: `More actions for ${person.displayName}` });
  await more.click();
  await page.getByRole('menuitem', { name: 'Revoke access' }).click();
  await page
    .getByRole('alertdialog', { name: `Revoke access for ${person.displayName}?` })
    .getByRole('button', { name: 'Revoke access', exact: true })
    .click();
  await expect(more).toHaveCount(0, { timeout: SAVED_HERE });
  await closeShareDialog(dialog);
}

test("a revoked person's offline edits never land, even when shared with again", async ({
  browser,
}) => {
  await withBenOffline(browser, async (scene) => {
    const { pageA, pageB, contextB, networkB, ben, open, closed } = scene;
    for (const { title } of [open, closed]) await revoke(pageA, title, ben);
    await waitUntilSent(pageA);

    // His device hears of it only once the server has refused both: hearing of it first, it would
    // clear the lines without trying to send them, and nothing would show that the server refuses.
    const pulls = '**/rpc/pull_changes*';
    await contextB.route(pulls, (route) => route.abort());
    await networkB.goOnline();
    for (const { id } of [open, closed]) {
      await expect.poll(() => networkB.isForbidden(id), { timeout: ONE_SYNC }).toBe(true);
    }
    await contextB.unroute(pulls);
    await expect(
      pageB.getByRole('heading', { name: 'You no longer have access to this document' }),
    ).toBeVisible({
      timeout: ONE_SYNC,
    });
    await expectNotListed(await contextB.newPage(), [open.title, closed.title]);
    for (const { line } of [open, closed]) {
      await expect.poll(() => whereSaved(pageB, line), { timeout: ONE_SYNC }).toBe('nowhere');
    }

    // Shared again, he writes in both. Ana gets that, and so everything his device had to send
    // before it: the offline lines aren't there.
    for (const { title, line } of [open, closed]) {
      const later = `Written after ${title}`;
      await goToList(pageA);
      await openFromList(pageA, title);
      await shareWith(pageA, title, ben, 'editor');
      await goToList(pageB);
      await openFromList(pageB, title);
      const editorB = editorOf(pageB, title);
      await expect(editorB).toContainText('Line from Ana', { timeout: ONE_SYNC });
      await addLine(pageB, editorB, later);
      const editorA = editorOf(pageA, title);
      await expect(editorA).toContainText(later, { timeout: ONE_SYNC });
      await expect(editorA).not.toContainText(line);
      await pageA.reload();
      await expect(editorA).toContainText(later, { timeout: ONE_SYNC });
      await expect(editorA).not.toContainText(line);
    }
  });
});

test('the owner reads a trashed document offline, and it stays in Trash', async ({
  browser,
  context,
  page,
}) => {
  const ana = await newUser('Ana Offline');
  const title = newTitle('Trashed');
  const network = await offlineSwitch(context);
  await signIn(page, ana);
  await createDocument(page, title);
  const editor = editorOf(page, title);
  await editor.click();
  await page.keyboard.insertText('Read me in Trash');
  await expect.poll(() => whereSaved(page, 'Read me in Trash')).not.toBe('nowhere');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });
  // Each page's code loads on its first visit, until the PWA precaches it (task 5.5).
  await openList(page, 'Trash');
  await goToList(page);
  await openFromList(page, title);
  await expect(editor).toContainText('Read me in Trash');

  await network.goOffline(page);
  await goToList(page);
  await confirmAction(page, title, 'Move to trash');
  await openList(page, 'Trash');
  await rowLink(page, title).click();
  await expect(page.getByText('This document is in Trash', { exact: true })).toBeVisible();
  await expect(editor).toContainText('Read me in Trash');
  await expect(editor).toHaveAttribute('contenteditable', 'false');

  await network.goOnline();
  await waitUntilSent(page);
  const other = await browser.newContext();
  try {
    const device = await other.newPage();
    await signIn(device, ana);
    await openList(device, 'Trash');
    await expect(rowLink(device, title)).toBeVisible({ timeout: ONE_SYNC });
    await openList(device, 'All documents');
    await expect(device.locator('.document-list')).toHaveAttribute('aria-busy', 'false');
    await expect(rowLink(device, title)).toHaveCount(0);
  } finally {
    await other.close();
  }
});
