// Task 4.6 end to end: Ana creates a share link; Ben signs in through it and gets its role,
// until she revokes it.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;
// Well under the 30-second interval: opening a link asks for a sync.
const PROMPTLY = 10_000;
// Well under a pull, so only the server's answer can explain the change.
const AT_ONCE = 5000;

/** Creates a document and an editor link to it; leaves the share dialog open. */
async function shareByLink(page: Page, title: string) {
  await createDocument(page, title);
  await expect(editorOf(page, title)).toBeVisible();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Share "${title}"` });
  await dialog.getByRole('button', { name: 'Create link' }).click();
  await dialog.getByRole('button', { name: /^Role for the link/ }).click();
  await page.getByRole('menuitemradio', { name: 'Editor' }).click();
  const field = dialog.getByRole('textbox', { name: 'The new link' });
  // Until the new document's create has synced, the server can't take a link for it, and the
  // app says to try again.
  await expect(async () => {
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(field).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: ONE_SYNC });
  return { dialog, url: await field.inputValue() };
}

test('a share link gives access after sign-in, until it is revoked', async ({ browser }) => {
  test.setTimeout(150_000);
  const { ana, ben } = readUsers();
  const title = `Share link ${randomBytes(4).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    await signIn(pageA, ana);
    const { dialog, url } = await shareByLink(pageA, title);

    // Ben, signed out, opens it: he signs in, then confirms the account.
    await pageB.goto(url);
    await expect(pageB.getByText('Sign in to open the shared document.')).toBeVisible();
    await pageB.getByLabel('Email').fill(ben.email);
    await pageB.getByLabel('Password').fill(ben.password);
    await pageB.getByRole('button', { name: 'Sign in with email' }).click();
    await expect(pageB.getByText(ben.email)).toBeVisible();
    expect(new URL(pageB.url()).hash).toBe('');
    await pageB.getByRole('button', { name: 'Open document' }).click();
    const editorB = editorOf(pageB, title);
    await expect(editorB).toHaveAttribute('contenteditable', 'true', { timeout: PROMPTLY });

    // Ana sees who joined.
    await expect(
      dialog.getByRole('list', { name: 'People with access' }).getByText(ben.displayName),
    ).toBeVisible({ timeout: ONE_SYNC });
    await expect(dialog.getByRole('list', { name: 'Share links' })).toContainText('1 joined');

    // She revokes the link: his access goes with it, and the link is dead.
    await dialog.getByRole('button', { name: /^More actions for the editor link/ }).click();
    await pageA.getByRole('menuitem', { name: 'Revoke link' }).click();
    await pageA
      .getByRole('alertdialog', { name: 'Revoke this editor link?' })
      .getByRole('button', { name: 'Revoke link' })
      .click();
    await expect(pageB.locator('[contenteditable="true"]')).toHaveCount(0, { timeout: AT_ONCE });
    await pageB.goto(url);
    await pageB.getByRole('button', { name: 'Open document' }).click();
    await expect(pageB.getByRole('alert')).toContainText("This link doesn't work.");
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("a link opened in a second tab doesn't wait for the interval", async ({ browser }) => {
  test.setTimeout(150_000);
  const { ana, ben } = readUsers();
  const title = `Second tab ${randomBytes(4).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const firstTab = await contextB.newPage();
  try {
    // The first tab holds the sync lock.
    await signIn(firstTab, ben);
    await signIn(pageA, ana);
    const { url } = await shareByLink(pageA, title);

    // Right after the first tab's own sync, so its next one is too far off to be what brings the
    // document. Nothing is happening there by now, so this one is the interval's.
    await firstTab.waitForResponse('**/rest/v1/rpc/pull_changes', { timeout: ONE_SYNC });

    const secondTab = await contextB.newPage();
    await secondTab.goto(url);
    await secondTab.getByRole('button', { name: 'Open document' }).click();
    await expect(editorOf(secondTab, title)).toBeVisible({ timeout: PROMPTLY });
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
