// Task 4.12: a document exported as HTML comes back as a new document, offline too; a Google
// Docs web page export imports with a banner naming what it left out; a zip is refused.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

const GOOGLE_FIXTURE = fileURLToPath(
  new URL('../../../packages/editor/src/interchange/fixtures/google-docs.html', import.meta.url),
);

/** The rail's Import file input (the button opens it). */
function importInput(page: Page) {
  return page.getByRole('navigation', { name: 'Main' }).locator('input[type="file"]');
}

test('exports a document and imports it back, offline', async ({ page, context }) => {
  const { ana } = readUsers();
  const title = `Export ${randomBytes(3).toString('hex')}`;
  await signIn(page, ana);
  await createDocument(page, title);
  await editorOf(page, title).click();
  await page.keyboard.type('Round trip ');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('bold');

  await page.getByRole('button', { name: `More actions for "${title}"` }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export as HTML' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(`${title}.html`);
  const file = await download.path();

  await context.setOffline(true);
  const before = page.url();
  await importInput(page).setInputFiles(file);
  await expect(page).not.toHaveURL(before);
  const imported = editorOf(page, title);
  await expect(imported).toContainText('Round trip bold');
  await expect(imported.locator('strong')).toHaveText('bold');
  await expect(page.getByText(/Some content wasn't imported/)).toHaveCount(0);
  await context.setOffline(false);
});

test('imports a Google Docs export with the banner', async ({ page }) => {
  const { ana } = readUsers();
  await signIn(page, ana);
  await importInput(page).setInputFiles(GOOGLE_FIXTURE);
  await expect(
    page.getByText("Some content wasn't imported: images, tables, checklists."),
  ).toBeVisible();
  const editor = editorOf(page, 'google-docs');
  await expect(editor.getByRole('heading', { name: 'Header 1' })).toBeVisible();
  await expect(editor.getByText(/^iPhone /)).toBeVisible();
});

test('refuses a zip', async ({ page }) => {
  const { ana } = readUsers();
  await signIn(page, ana);
  await importInput(page).setInputFiles({
    name: 'Untitled document.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]),
  });
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('alert')).toHaveText(
    'Choose an .html file',
  );
});

test('prints the whole title and none of the app', async ({ page }) => {
  const { ana } = readUsers();
  const title =
    `Print ${randomBytes(3).toString('hex')} ${'with a title long enough to wrap '.repeat(4)}`.trim();
  await signIn(page, ana);
  await createDocument(page, title);
  await editorOf(page, title).click();
  await page.keyboard.type('Printed words');
  await page.emulateMedia({ media: 'print' });
  const heading = page.locator('.print-title');
  await expect(heading).toBeVisible();
  await expect(heading).toHaveText(title);
  expect(
    await heading.evaluate((element) => element.getBoundingClientRect().height),
  ).toBeGreaterThan(
    await heading.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight) * 1.5),
  );
  await expect(page.locator('.document-header')).toBeHidden();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(editorOf(page, title)).toContainText('Printed words');
  await page.emulateMedia({ media: 'screen' });
  await expect(heading).toBeHidden();
});
