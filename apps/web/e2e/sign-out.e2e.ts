// Task 5.4 end to end: signing out names the documents it would lose and asks, or waits for the
// last words to upload. Unit tests cover the wording and the waiting; these use a real browser's
// database, connection and dialogs.
import { randomBytes } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createDocument, editorOf, offlineSwitch, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

test.setTimeout(120_000);

const newTitle = () => `Sign-out ${randomBytes(3).toString('hex')}`;

/** Creates a document with some text, and waits until the server has it. */
async function savedDocument(page: Page, title: string): Promise<Locator> {
  await createDocument(page, title);
  const editor = editorOf(page, title);
  await editor.click();
  await page.keyboard.type('First words');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });
  return editor;
}

async function signOut(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: /Account$/ })
    .click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
}

const signInButton = (page: Page) => page.getByRole('button', { name: 'Continue with Google' });

test('offline, signing out names the document and asks', async ({ page, context }) => {
  const network = await offlineSwitch(context);
  await signIn(page, readUsers().ana);
  const title = newTitle();
  const editor = await savedDocument(page, title);
  await network.goOffline(page);
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' written offline');

  await signOut(page);
  const dialog = page.getByRole('alertdialog', { name: 'Sign out?' });
  await expect(dialog.getByRole('listitem').filter({ hasText: title })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(editor).toContainText('First words written offline');

  await signOut(page);
  await dialog.getByRole('button', { name: 'Sign out anyway' }).click();
  await expect(signInButton(page)).toBeVisible();
});

test('a document made offline is listed as only on this device', async ({ page, context }) => {
  const network = await offlineSwitch(context);
  await signIn(page, readUsers().ana);
  await savedDocument(page, newTitle());
  await network.goOffline(page);
  // From the list: beside an open document, its title field would take the new one's title.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'All documents', exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
  const title = newTitle();
  await createDocument(page, title);

  await signOut(page);

  const dialog = page.getByRole('alertdialog', { name: 'Sign out?' });
  await expect(
    dialog
      .getByRole('list', { name: /only on this device/ })
      .getByRole('listitem')
      .filter({ hasText: title }),
  ).toBeVisible();
});

test('online, signing out waits for the last words instead of asking', async ({ page }) => {
  const { ana } = readUsers();
  await signIn(page, ana);
  const title = newTitle();
  await savedDocument(page, title);
  // Records a dialog that shows even for a moment.
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { dialogsSeen: seen });
    new MutationObserver(() => {
      for (const dialog of document.querySelectorAll('[role="alertdialog"]')) {
        seen.push(dialog.textContent);
      }
    }).observe(document.body, { subtree: true, childList: true });
  });

  await page.keyboard.type(' and last words');
  await signOut(page);

  await expect(signInButton(page)).toBeVisible({ timeout: 20_000 });
  expect(
    await page.evaluate(() => (window as unknown as { dialogsSeen: string[] }).dialogsSeen),
  ).toEqual([]);

  await signIn(page, ana);
  await page
    .getByRole('list', { name: 'All documents' })
    .getByRole('link', { name: title })
    .click({ timeout: ONE_SYNC });
  await expect(editorOf(page, title)).toContainText('First words and last words', {
    timeout: ONE_SYNC,
  });
});
