// Task 4.11: a viewer makes a copy of a shared document and lands in it, theirs to edit. Once
// the owner turns copying off, the viewer is told so, and the owner can still copy.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

// Two people sign in and wait for several syncs.
test.setTimeout(240_000);

const SETTING = 'Let people with access make a copy';

/** The open document's "⋯" menu. */
async function openMenu(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: `More actions for "${title}"` }).click();
}

/** Chooses Make a copy and waits for the copy to open. */
async function makeCopy(page: Page, title: string): Promise<void> {
  await openMenu(page, title);
  await page.getByRole('menuitem', { name: 'Make a copy', exact: true }).click();
  await expect(editorOf(page, `Copy of ${title}`)).toBeVisible();
}

test('a viewer copies a shared document, until the owner turns copying off', async ({
  browser,
}) => {
  const { ana, ben } = readUsers();
  const title = `Copies ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    // Ana writes, and shares the document with Ben as a viewer.
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    await editorOf(pageA, title).click();
    await pageA.keyboard.type('Shared words');
    await pageA.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = pageA.getByRole('dialog', { name: `Share "${title}"` });
    await dialog.getByRole('searchbox', { name: 'Add people' }).fill(ben.email);
    await dialog
      .getByRole('list', { name: 'Search results' })
      .getByRole('button', { name: `Add ${ben.displayName}` })
      .click();
    await pageA.getByRole('menuitem', { name: 'Add as viewer' }).click();
    await expect(
      dialog.getByRole('list', { name: 'People with access' }).getByText('Waiting to sync'),
    ).toHaveCount(0, { timeout: ONE_SYNC });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    // Ben copies it: the copy is his to edit, holds the words, and reaches the server.
    await signIn(pageB, ben);
    await pageB
      .getByRole('list', { name: 'All documents' })
      .getByRole('link', { name: title })
      .click({ timeout: ONE_SYNC });
    await expect(editorOf(pageB, title)).toContainText('Shared words', { timeout: ONE_SYNC });
    const source = pageB.url();
    await makeCopy(pageB, title);
    expect(pageB.url()).not.toBe(source);
    const copy = editorOf(pageB, `Copy of ${title}`);
    await expect(copy).toContainText('Shared words');
    await expect(copy).toHaveAttribute('contenteditable', 'true', { timeout: ONE_SYNC });
    await expect(pageB.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });
    await pageB.reload();
    await expect(editorOf(pageB, `Copy of ${title}`)).toContainText('Shared words');

    // Ana turns copying off; once Ben's device hears of it, he is told why he can't.
    await pageA.getByRole('button', { name: 'Share', exact: true }).click();
    // It shows the stored setting, so it turns off once the write lands, just after the click.
    const setting = dialog.getByRole('checkbox', { name: SETTING });
    await setting.click();
    await expect(setting).not.toBeChecked();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await pageB.goto(source);
    await expect(editorOf(pageB, title)).toContainText('Shared words', { timeout: ONE_SYNC });
    await expect(async () => {
      await pageB.reload();
      await openMenu(pageB, title);
      await expect(
        pageB.getByRole('menuitem', { name: 'Make a copy', exact: true }),
      ).toHaveAttribute('aria-disabled', 'true', { timeout: 5_000 });
    }).toPass({ timeout: 2 * ONE_SYNC });
    await expect(pageB.getByText('The owner has turned off copying')).toBeVisible();

    // The owner still can.
    await makeCopy(pageA, title);
    await expect(editorOf(pageA, `Copy of ${title}`)).toContainText('Shared words');
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
