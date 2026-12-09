// Handed on from 2.4: Firefox clicks the focused button on a Space keyup. Choosing Share from
// a row's menu with Space must leave the share dialog open, with focus in its search field.
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createDocument, signIn } from './app';
import { readUsers } from './users';

test('choosing Share with Space keeps the dialog open', async ({ page }) => {
  const title = `Space key ${randomBytes(3).toString('hex')}`;
  await signIn(page, readUsers().ana);
  await createDocument(page, title);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'All documents' })
    .click();

  await page.getByRole('button', { name: `More actions for "${title}"` }).focus();
  await page.keyboard.press(' ');
  const share = page.getByRole('menuitem', { name: 'Share' });
  await page.keyboard.press('ArrowDown');
  await expect(share).toBeFocused();
  await page.keyboard.press(' ');

  const dialog = page.getByRole('dialog', { name: `Share "${title}"` });
  const field = dialog.getByRole('searchbox', { name: 'Add people' });
  await expect(field).toBeFocused();
  // Typing proves the Space keyup has been handled and focus stayed in the dialog.
  await page.keyboard.type('x');
  await expect(field).toHaveValue('x');
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
});
