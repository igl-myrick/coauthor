// Trash (task 4.8): a document moved to Trash goes for everyone at once, comes back when its
// owner restores it, and is gone for good once deleted forever. Offline too.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;
// Well under a pull, so only the server's refusal, and the sync it asks for, can explain it.
const AT_ONCE = 10_000;

const newTitle = () => `Trash ${randomBytes(3).toString('hex')}`;

/** Opens a list from the rail. */
async function openList(page: Page, name: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name, exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

const rowLink = (page: Page, title: string) =>
  page.getByRole('main').getByRole('link', { name: title, exact: true });

async function choose(page: Page, title: string, entry: string): Promise<void> {
  await page.getByRole('button', { name: `More actions for "${title}"` }).click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}

/** Chooses an action that asks first, and confirms it. */
async function confirm(page: Page, title: string, entry: string): Promise<void> {
  await choose(page, title, entry);
  await page.getByRole('alertdialog').getByRole('button', { name: entry, exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(rowLink(page, title)).toHaveCount(0);
}

const banner = (page: Page) => page.getByText('This document is in Trash', { exact: true });

test('a trashed document goes for everyone and comes back', async ({ browser }) => {
  test.setTimeout(180_000);
  const { ana, ben } = readUsers();
  const title = newTitle();
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    // Ana creates the document and shares it with Ben as an editor.
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    await editorOf(pageA, title).click();
    await pageA.keyboard.type('Line from Ana.');
    await pageA.getByRole('button', { name: 'Share', exact: true }).click();
    const share = pageA.getByRole('dialog', { name: `Share "${title}"` });
    await share.getByRole('searchbox', { name: 'Add people' }).fill(ben.email);
    await share
      .getByRole('list', { name: 'Search results' })
      .getByRole('button', { name: `Add ${ben.displayName}` })
      .click();
    await pageA.getByRole('menuitem', { name: 'Add as editor' }).click();
    const withAccess = share.getByRole('list', { name: 'People with access' });
    await expect(withAccess.getByText('Waiting to sync')).toHaveCount(0, { timeout: ONE_SYNC });
    await share.getByRole('button', { name: 'Close' }).click();
    await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    // Ben opens it.
    await signIn(pageB, ben);
    await rowLink(pageB, title).click({ timeout: ONE_SYNC });
    const editorB = editorOf(pageB, title);
    await expect(editorB).toContainText('Line from Ana.', { timeout: ONE_SYNC });

    // Ana moves it to Trash: Ben is told at once, by name.
    const trashedByAna = pageB.getByRole('heading', {
      level: 1,
      name: `Moved to trash by ${ana.displayName}`,
    });
    await openList(pageA, 'All documents');
    await confirm(pageA, title, 'Move to trash');
    await expect(trashedByAna).toBeVisible({ timeout: AT_ONCE });
    await expect(editorB).toHaveCount(0);

    // She can read and copy it there, but not edit it.
    await openList(pageA, 'Trash');
    await rowLink(pageA, title).click();
    const editorA = editorOf(pageA, title);
    await expect(banner(pageA)).toBeVisible();
    await expect(editorA).toHaveAttribute('contenteditable', 'false');
    await expect(editorA).toContainText('Line from Ana.');
    await editorA.click();
    await pageA.keyboard.press('ControlOrMeta+A');
    expect(await pageA.evaluate(() => getSelection()?.toString())).toContain('Line from Ana.');

    // She restores it, and both can edit again.
    await pageA.getByRole('button', { name: 'Restore' }).click();
    await expect(banner(pageA)).toHaveCount(0);
    await expect(editorA).toHaveAttribute('contenteditable', 'true', { timeout: ONE_SYNC });
    await expect(pageA.getByText('You can view this document')).toHaveCount(0);
    await expect(editorB).toHaveAttribute('contenteditable', 'true', { timeout: ONE_SYNC });
    await editorB.click();
    await pageB.keyboard.press('ControlOrMeta+End');
    await pageB.keyboard.type(' And Ben.');
    await expect(editorA).toContainText('And Ben.', { timeout: ONE_SYNC });

    // Deleted forever, it is gone for both.
    await openList(pageA, 'All documents');
    await confirm(pageA, title, 'Move to trash');
    await expect(trashedByAna).toBeVisible({ timeout: AT_ONCE });
    await openList(pageA, 'Trash');
    await confirm(pageA, title, 'Delete forever');
    await openList(pageA, 'All documents');
    await expect(pageA.locator('.document-list')).toHaveAttribute('aria-busy', 'false');
    await expect(rowLink(pageA, title)).toHaveCount(0);
    await expect(pageB.getByText("This document isn't on this device.")).toBeVisible({
      timeout: ONE_SYNC,
    });
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test('trash and restore work offline', async ({ browser, page, context }) => {
  test.setTimeout(120_000);
  const { ana } = readUsers();
  const [kept, trashed] = [newTitle(), newTitle()];
  await signIn(page, ana);
  for (const title of [kept, trashed]) {
    await createDocument(page, title);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });
    await openList(page, 'All documents');
  }

  // Each page's code loads on its first visit, until the PWA precaches it (task 5.5).
  await openList(page, 'Trash');
  await openList(page, 'All documents');
  await context.setOffline(true);
  for (const title of [kept, trashed]) await confirm(page, title, 'Move to trash');
  await openList(page, 'Trash');
  await expect(rowLink(page, trashed)).toBeVisible();
  await choose(page, kept, 'Restore');
  await expect(rowLink(page, kept)).toHaveCount(0);
  await openList(page, 'All documents');
  await expect(rowLink(page, kept)).toBeVisible();
  await context.setOffline(false);

  // Another device of hers ends up the same.
  const other = await browser.newContext();
  try {
    const device = await other.newPage();
    await signIn(device, ana);
    await openList(device, 'Trash');
    await expect(rowLink(device, trashed)).toBeVisible({ timeout: ONE_SYNC });
    await expect(rowLink(device, kept)).toHaveCount(0);
    await openList(device, 'All documents');
    await expect(rowLink(device, kept)).toBeVisible();
    await expect(rowLink(device, trashed)).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test('a long title wraps in the dialogs on a phone', async ({ page }) => {
  const title = `${randomBytes(3).toString('hex')}${'x'.repeat(194)}`;
  await signIn(page, readUsers().ana);
  await createDocument(page, title);
  await openList(page, 'All documents');
  const expectFits = async (entry: string) => {
    await page.setViewportSize({ width: 375, height: 700 });
    await choose(page, title, entry);
    const dialog = page.getByRole('alertdialog');
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const name of ['Cancel', entry]) {
      await expect(dialog.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
  };
  await expectFits('Move to trash');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Move to trash' }).click();
  await expect(rowLink(page, title)).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openList(page, 'Trash');
  await expectFits('Delete forever');

  // Drawn in the danger color, and not in the plain button's while pointed at; ply's own button color used to win.
  const button = page.getByRole('alertdialog').getByRole('button', { name: 'Delete forever' });
  const danger = await button.evaluate((el) => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--co-danger)';
    el.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  });
  await expect(button).toHaveCSS('background-color', danger);
  const plainHover = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--ply-btn-secondary-bg-hover)';
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  });
  await button.hover();
  await expect(button).not.toHaveCSS('background-color', danger);
  await expect(button).not.toHaveCSS('background-color', plainHover);
});
