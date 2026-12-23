// Steps a person takes in the app, found by role and accessible name.
import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { TestUser } from './users';

/** Signs in through the local-only email form and waits for the document list. */
export async function signIn(page: Page, user: TestUser): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in with email' }).click();
  // Usually 2 s, but 4 s and more in Firefox with other tests running: the development build
  // loads the list's files one by one.
  await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible({
    timeout: 20_000,
  });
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

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

/**
 * Adds someone to the open document in the share dialog, and waits until the server has it. The
 * dialog stays open. Their row is waited for first: until it shows, nothing says "Waiting to
 * sync", which would pass for synced, and the dialog is still changing size, so a click in it can
 * miss.
 */
export async function addToDocument(
  page: Page,
  title: string,
  person: TestUser,
  role: 'viewer' | 'commenter' | 'editor',
): Promise<Locator> {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Share "${title}"` });
  await dialog.getByRole('searchbox', { name: 'Add people' }).fill(person.email);
  await dialog
    .getByRole('list', { name: 'Search results' })
    .getByRole('button', { name: `Add ${person.displayName}` })
    .click();
  await page.getByRole('menuitem', { name: `Add as ${role}` }).click();
  const row = dialog
    .getByRole('list', { name: 'People with access' })
    .getByRole('listitem')
    .filter({ hasText: person.displayName });
  await expect(row).toBeVisible();
  await expect(row.getByText('Waiting to sync')).toHaveCount(0, { timeout: ONE_SYNC });
  return dialog;
}

/** Closes the share dialog, and checks it has: left open, it would block every later click. */
export async function closeShareDialog(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
}

/** Shares the open document with someone, waits until the server has it, and closes the dialog. */
export async function shareWith(...share: Parameters<typeof addToDocument>): Promise<void> {
  await closeShareDialog(await addToDocument(...share));
}

/** The document's page: the editor, named by the document's title. */
export function editorOf(page: Page, title: string) {
  return page.getByRole('textbox', { name: title, exact: true });
}

/** How far the document page is scrolled: the window scrolls it. */
export async function pageScroll(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}

/**
 * The highest the page is scrolled to (the smallest scroll) while `action` runs and for a moment
 * after: a jump to the top shows here even when something scrolls back down afterwards.
 */
export async function highestScrollDuring(
  page: Page,
  action: () => Promise<void>,
): Promise<number> {
  await page.evaluate(() => {
    const holder = window as unknown as { highestScroll: number };
    holder.highestScroll = window.scrollY;
    window.addEventListener('scroll', () => {
      holder.highestScroll = Math.min(holder.highestScroll, window.scrollY);
    });
  });
  await action();
  // Time for a late jump to land: when there is none, nothing on screen says so.
  await page.waitForTimeout(300);
  return page.evaluate(() => (window as unknown as { highestScroll: number }).highestScroll);
}

/**
 * Turns Show all threads on for every page `context` opens (4.10f): the preference this device
 * keeps, set before the app reads it.
 */
export async function showAllThreads(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    // Only the app's own pages: frames such as about:blank may have no storage.
    if (location.protocol !== 'http:') return;
    const key = 'coauthor:preferences';
    const stored = JSON.parse(localStorage.getItem(key) ?? '{"state":{},"version":0}') as {
      state: Record<string, unknown>;
      version: number;
    };
    localStorage.setItem(
      key,
      JSON.stringify({ ...stored, state: { ...stored.state, showAllThreads: true } }),
    );
  });
}
