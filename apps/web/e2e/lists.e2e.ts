// The document lists (task 4.7): star and archive from a row's menu, and where the document
// shows afterwards. And the row menu's layout, which jsdom can't see.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, signIn } from './app';
import { readUsers } from './users';

const newTitle = () => `Lists ${randomBytes(3).toString('hex')}`;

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

const rowMenu = (page: Page, title: string) =>
  page.getByRole('button', { name: `More actions for "${title}"` });

async function choose(page: Page, title: string, entry: string): Promise<void> {
  await rowMenu(page, title).click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}

/** The open menu: in the top layer, its box, and whether it has to scroll. */
const openMenu = (page: Page) =>
  page.evaluate(() => {
    const popover = document.querySelector('.menu-popover');
    if (popover === null) throw new Error('no menu is open');
    const { left, right, top, bottom } = popover.getBoundingClientRect();
    return {
      topLayer: popover.matches(':popover-open'),
      left,
      right,
      top,
      bottom,
      scrolls: popover.scrollHeight > popover.clientHeight,
      width: document.documentElement.clientWidth,
      height: window.innerHeight,
    };
  });

test('a document moves through the lists', async ({ page }) => {
  const title = newTitle();
  await signIn(page, readUsers().ana);
  await createDocument(page, title);

  // Creating it opened it.
  await openList(page, 'Recent');
  await expect(rowLink(page, title)).toBeVisible();
  await choose(page, title, 'Star');

  await openList(page, 'Starred');
  await expect(rowLink(page, title)).toBeVisible();
  await choose(page, title, 'Archive');
  await expect(rowLink(page, title)).toHaveCount(0);

  for (const list of ['All documents', 'Recent', 'Starred']) {
    await openList(page, list);
    await expect(page.locator('.document-list')).toHaveAttribute('aria-busy', 'false');
    await expect(rowLink(page, title)).toHaveCount(0);
  }

  await openList(page, 'Archived');
  await expect(rowLink(page, title)).toBeVisible();
  await choose(page, title, 'Unarchive');
  await expect(rowLink(page, title)).toHaveCount(0);

  for (const list of ['All documents', 'Recent', 'Starred']) {
    await openList(page, list);
    await expect(rowLink(page, title)).toBeVisible();
  }
});

test("row menus fit a short window and sit above the phone's top bar", async ({ page }) => {
  const title = newTitle();
  await page.setViewportSize({ width: 1280, height: 480 });
  await signIn(page, readUsers().ana);
  await createDocument(page, title);
  await openList(page, 'All documents');

  // The newest document is the first row, with little room above it.
  await rowMenu(page, title).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Open', 'Share', 'Star', 'Archive']);
  const popover = await openMenu(page);
  expect(popover.scrolls).toBe(false);
  expect(popover.top).toBeGreaterThanOrEqual(0);
  expect(popover.bottom).toBeLessThanOrEqual(popover.height);
  expect(popover.left).toBeGreaterThanOrEqual(0);
  expect(popover.right).toBeLessThanOrEqual(popover.width);
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 375, height: 700 });
  const expectSheet = async () => {
    const sheet = await openMenu(page);
    expect(sheet.topLayer).toBe(true);
    expect([sheet.left, sheet.right]).toEqual([0, sheet.width]);
    expect(sheet.bottom).toBe(sheet.height);
  };
  await rowMenu(page, title).click();
  await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeVisible();
  await expectSheet();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('button', { name: /, Account$/ }).click();
  await expect(page.getByRole('menu', { name: 'Account' })).toBeVisible();
  await expectSheet();
});
