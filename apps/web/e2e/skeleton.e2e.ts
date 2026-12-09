// Milestone 2's "done when": A signs in, creates a document, shares it with B as an editor,
// and both edit it together in real time in two browsers.
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

test('A shares a document with B and both edit it live', async ({ browser }) => {
  const { ana, ben } = readUsers();
  // Its own title per attempt: a retry or a repeat signs in the same two users.
  const TITLE = `Walking skeleton ${randomBytes(3).toString('hex')}`;
  const pageA = await (await browser.newContext()).newPage();
  const pageB = await (await browser.newContext()).newPage();

  // A creates the document and writes a line.
  await signIn(pageA, ana);
  await createDocument(pageA, TITLE);
  const editorA = editorOf(pageA, TITLE);
  await editorA.click();
  await pageA.keyboard.type('Line from Ana.');

  // A shares it with B as an editor (the default role).
  await pageA.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = pageA.getByRole('dialog', { name: `Share "${TITLE}"` });
  await dialog.getByRole('searchbox', { name: 'Add people' }).fill(ben.email);
  await dialog
    .getByRole('list', { name: 'Search results' })
    .getByRole('button', { name: `Add ${ben.displayName}` })
    .click();
  const withAccess = dialog.getByRole('list', { name: 'People with access' });
  await expect(withAccess.getByRole('listitem').filter({ hasText: ben.displayName })).toContainText(
    'Editor',
  );
  // The grant has reached the server (checked while the dialog, and so the list, is open).
  await expect(withAccess.getByText('Waiting to sync')).toHaveCount(0, { timeout: ONE_SYNC });
  await dialog.getByRole('button', { name: 'Close' }).click();

  // A's content has reached the collab server before B looks.
  await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

  // B finds the document and sees A's line.
  await signIn(pageB, ben);
  await pageB
    .getByRole('list', { name: 'All documents' })
    .getByRole('link', { name: TITLE })
    .click({ timeout: ONE_SYNC });
  const editorB = editorOf(pageB, TITLE);
  await expect(editorB).toContainText('Line from Ana.', { timeout: ONE_SYNC });

  // B writes; A sees it without reloading.
  await editorB.click();
  await pageB.keyboard.press('ControlOrMeta+End');
  await pageB.keyboard.press('Enter');
  await pageB.keyboard.type('Line from Ben.');
  await expect(editorA).toContainText('Line from Ben.');

  // A writes again; B sees it.
  await editorA.click();
  await pageA.keyboard.press('ControlOrMeta+End');
  await pageA.keyboard.press('Enter');
  await pageA.keyboard.type('Second line from Ana.');
  await expect(editorB).toContainText('Second line from Ana.');
});
