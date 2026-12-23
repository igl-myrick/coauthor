// Task 5.10 end to end: once a newer app has upgraded the local database, a tab running this one
// stops using it and asks for a reload (old tabs design).
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// A page's first load, as in signIn: the development build loads its files one by one.
const FIRST_LOAD = 20_000;

/** How many tabs hold the lock that lets one of them sync. */
const syncLocksHeld = (page: Page) =>
  page.evaluate(async () => {
    const { held = [] } = await navigator.locks.query();
    return held.filter((lock) => lock.name === 'coauthor-sync:coauthor').length;
  });

/** Upgrades the local database, as a newer app's tab would when it opens. */
const upgradeDatabase = (page: Page) =>
  page.evaluate(async () => {
    /** Opens and closes the database; returns its version. */
    const open = (version?: number) =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('coauthor', version);
        request.onsuccess = () => {
          const opened = request.result.version;
          request.result.close();
          resolve(opened);
        };
        request.onerror = () => {
          reject(request.error ?? new Error('Opening the database failed'));
        };
      });
    // The next Dexie version, in IndexedDB's numbers.
    await open((await open()) + 10);
  });

test('a tab open while a newer app upgrades the database asks for a reload', async ({
  context,
  page,
}) => {
  test.setTimeout(90_000);
  const title = `Old tab ${randomBytes(4).toString('hex')}`;
  await signIn(page, readUsers().ana);
  await createDocument(page, title);
  const editor = editorOf(page, title);
  await editor.click();
  await page.keyboard.type('Typed before the upgrade');
  await expect(editor).toHaveText('Typed before the upgrade');
  await expect.poll(() => syncLocksHeld(page)).toBe(1);

  // The app's origin, but not the app, which would be told about the upgrade too.
  const newer = await context.newPage();
  await newer.goto('/theme-init.js');
  await upgradeDatabase(newer);

  const heading = page.getByRole('heading', { level: 1, name: 'coauthor has been updated' });
  await expect(heading).toBeFocused();
  await expect(editor).toHaveCount(0);
  // The updated tab can sync while the old one stays open.
  await expect.poll(() => syncLocksHeld(newer)).toBe(0);

  // The reloaded app is still the old one, now opened after the upgrade.
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Reload' }).click();
  await reloaded;
  await expect(heading).toBeFocused({ timeout: FIRST_LOAD });
  await expect(page.getByLabel('Email')).toHaveCount(0);
});
