import { expect, test } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

test('a test user signs in through the email form', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
});

test('the app talks to the e2e collab server', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Smoke');
  await editorOf(page, 'Smoke').fill('hello');
  // "Saved" needs the content to reach a collab server; a URL from .env.local would miss it.
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: 45_000 });
});
