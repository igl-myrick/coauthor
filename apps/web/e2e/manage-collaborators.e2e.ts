// Task 4.4 in real browsers, where a modal <dialog> makes everything under it inert (jsdom
// doesn't): where focus lands when a confirmation or the share dialog closes, and that Escape
// in a confirmation closes only the confirmation. Then B leaves a document A shared.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

/** Shares the open document with `email` as an editor and waits until the grant has synced. */
async function shareWith(page: Page, title: string, email: string, name: string) {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Share "${title}"` });
  await dialog.getByRole('searchbox', { name: 'Add people' }).fill(email);
  await dialog
    .getByRole('list', { name: 'Search results' })
    .getByRole('button', { name: `Add ${name}` })
    .click();
  await page.getByRole('menuitem', { name: 'Add as editor' }).click();
  const withAccess = dialog.getByRole('list', { name: 'People with access' });
  await expect(withAccess.getByRole('listitem').filter({ hasText: name })).toContainText(name);
  await expect(withAccess.getByText('Waiting to sync')).toHaveCount(0, { timeout: ONE_SYNC });
  return dialog;
}

test('focus returns to what opened a confirmation, and to Share when the dialog closes', async ({
  page,
}) => {
  const { ana, ben } = readUsers();
  const title = `Focus ${randomBytes(3).toString('hex')}`;
  await signIn(page, ana);
  await createDocument(page, title);
  await expect(editorOf(page, title)).toBeVisible();
  const dialog = await shareWith(page, title, ben.email, ben.displayName);
  const more = dialog.getByRole('button', { name: `More actions for ${ben.displayName}` });
  const confirmation = page.getByRole('alertdialog', {
    name: `Make ${ben.displayName} the owner?`,
  });

  // The role menu opens over the modal share dialog; a choice writes, Escape goes back to it.
  const role = dialog.getByRole('button', { name: `Role for ${ben.displayName}` });
  await expect(role).toHaveText('Editor');
  await role.click();
  await page.getByRole('menuitemradio', { name: 'Viewer' }).click();
  await expect(role).toHaveText('Viewer');
  await expect(role).toBeFocused();
  await role.click();
  await expect(page.getByRole('menuitemradio', { name: 'Viewer' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(role).toBeFocused();

  // Cancel: back on the row's "⋯".
  await more.click();
  await page.getByRole('menuitem', { name: 'Make owner' }).click();
  await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(more).toBeFocused();

  // Escape: only the confirmation closes, and focus is back on the "⋯" again.
  await more.click();
  await page.getByRole('menuitem', { name: 'Make owner' }).click();
  await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(more).toBeFocused();

  // Revoke access asks too; Escape leaves Ben's access and focus where they were.
  const revoke = page.getByRole('alertdialog', { name: `Revoke access for ${ben.displayName}?` });
  await more.click();
  await page.getByRole('menuitem', { name: 'Revoke access' }).click();
  await expect(revoke.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(revoke).toHaveCount(0);
  await expect(more).toBeFocused();

  // Closing the share dialog puts focus back on the header's Share button.
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeFocused();
});

test('B leaves a document A shared, after a confirmation that keeps focus', async ({ browser }) => {
  const { ana, ben } = readUsers();
  const title = `Leave ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    await expect(editorOf(pageA, title)).toBeVisible();
    await shareWith(pageA, title, ben.email, ben.displayName);

    await signIn(pageB, ben);
    await pageB
      .getByRole('list', { name: 'All documents' })
      .getByRole('link', { name: title })
      .click({ timeout: ONE_SYNC });
    await expect(editorOf(pageB, title)).toBeVisible();
    await pageB.getByRole('button', { name: 'People', exact: true }).click();
    const dialog = pageB.getByRole('dialog', { name: `People with access to "${title}"` });
    const leave = dialog.getByRole('button', { name: 'Leave document' });
    const confirmation = pageB.getByRole('alertdialog', { name: `Leave "${title}"?` });

    await leave.click();
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await pageB.keyboard.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(leave).toBeFocused();

    await leave.click();
    await confirmation.getByRole('button', { name: 'Leave', exact: true }).click();
    await expect(pageB.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(
      pageB.getByRole('list', { name: 'All documents' }).getByRole('link', { name: title }),
    ).toHaveCount(0);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
