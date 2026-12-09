// Steps a person takes in the app, found by role and accessible name.
import { expect, type Page } from '@playwright/test';
import type { TestUser } from './users';

/** Signs in through the local-only email form and waits for the document list. */
export async function signIn(page: Page, user: TestUser): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in with email' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
}

/** Creates a document from the list and gives it a title, saved at once (leaving the field saves). */
export async function createDocument(page: Page, title: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: 'New document' })
    .click();
  const field = page.getByRole('textbox', { name: 'Title', exact: true });
  await field.fill(title);
  await field.press('Tab');
}

/** The document's page: the editor, named by the document's title. */
export function editorOf(page: Page, title: string) {
  return page.getByRole('textbox', { name: title, exact: true });
}
