// Steps a person takes in the app, found by role and accessible name.
import { expect, type BrowserContext, type Page } from '@playwright/test';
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
