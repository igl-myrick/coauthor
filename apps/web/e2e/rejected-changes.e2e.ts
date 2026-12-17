// Rejected changes (task 4.9): a change the server rejected is undone and explained, in the
// document and in the lists, until it is dismissed. A document whose create it rejected can be
// discarded.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

const newTitle = () => `Rejected ${randomBytes(3).toString('hex')}`;

const rowLink = (page: Page, title: string) =>
  page.getByRole('main').getByRole('link', { name: title, exact: true });
const badge = (page: Page, title: string) =>
  page.getByRole('button', { name: `Not saved: "${title}"` });
const listRead = (page: Page) =>
  expect(page.locator('.document-list')).toHaveAttribute('aria-busy', 'false');

/** The open document's ID, once the server has it and every change to it. */
async function syncedDocumentId(page: Page): Promise<string> {
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  await expect
    .poll(
      () =>
        page.evaluate(async (documentId) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const open = indexedDB.open('coauthor');
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(new Error('could not open the database'));
          });
          const row = await new Promise<{ syncState: string; changeSeq: number | null }>(
            (resolve, reject) => {
              const get = db.transaction('documents').objectStore('documents').get(documentId);
              get.onsuccess = () =>
                resolve(get.result as { syncState: string; changeSeq: number | null });
              get.onerror = () => reject(new Error('could not read the document'));
            },
          );
          db.close();
          return row.syncState === 'synced' && row.changeSeq !== null;
        }, id),
      { timeout: ONE_SYNC },
    )
    .toBe(true);
  return id;
}

/** Writes rows straight to the local database: what the server's rejections leave there. */
async function putRows(
  page: Page,
  store: 'documents' | 'rejectedChanges',
  rows: Record<string, unknown>[],
): Promise<void> {
  await page.evaluate(
    async ({ store, rows }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('coauthor');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(new Error('could not open the database'));
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        const table = tx.objectStore(store);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(new Error('could not write'));
        for (const row of rows) {
          const id = row['id'];
          if (typeof id !== 'string') {
            table.put(row);
            continue;
          }
          const get = table.get(id);
          get.onsuccess = () => {
            table.put({ ...get.result, ...row });
          };
        }
      });
      db.close();
    },
    { store, rows },
  );
}

test('a rename by someone who became a viewer is explained', async ({ browser }) => {
  test.setTimeout(180_000);
  const { ana, ben } = readUsers();
  const title = newTitle();
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    await expect(editorOf(pageA, title)).toBeVisible();
    await pageA.getByRole('button', { name: 'Share', exact: true }).click();
    const share = pageA.getByRole('dialog', { name: `Share "${title}"` });
    await share.getByRole('searchbox', { name: 'Add people' }).fill(ben.email);
    await share
      .getByRole('list', { name: 'Search results' })
      .getByRole('button', { name: `Add ${ben.displayName}` })
      .click();
    await pageA.getByRole('menuitem', { name: 'Add as editor' }).click();
    const role = share.getByRole('button', { name: `Role for ${ben.displayName}` });
    const waiting = share
      .getByRole('list', { name: 'People with access' })
      .getByText('Waiting to sync');
    await expect(role).toHaveText('Editor');
    await expect(waiting).toHaveCount(0, { timeout: ONE_SYNC });

    await signIn(pageB, ben);
    await rowLink(pageB, title).click({ timeout: ONE_SYNC });
    const field = pageB.getByRole('textbox', { name: 'Title', exact: true });
    await expect(field).toBeVisible();

    // Offline, Ben renames it. Meanwhile Ana makes him a viewer.
    await contextB.setOffline(true);
    await field.fill(`${title} final`);
    await field.press('Tab');
    await expect(editorOf(pageB, `${title} final`)).toBeVisible();
    await role.click();
    await pageA.getByRole('menuitemradio', { name: 'Viewer' }).click();
    await expect(role).toHaveText('Viewer');
    await expect(waiting).toHaveCount(0, { timeout: ONE_SYNC });

    // Back online, his rename is undone, and the document says so.
    await contextB.setOffline(false);
    await expect(pageB.getByText("Some of your changes weren't saved")).toBeVisible({
      timeout: ONE_SYNC,
    });
    await expect(pageB.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible({
      timeout: ONE_SYNC,
    });

    // So does the list, which explains it.
    await pageB
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'All documents', exact: true })
      .click();
    await badge(pageB, title).click();
    const dialog = pageB.getByRole('dialog', { name: `Changes not saved to "${title}"` });
    await expect(
      dialog.getByText(`Couldn't rename this document to "${title} final".`),
    ).toBeVisible();
    await expect(dialog.getByText('You no longer have permission to edit it.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Dismiss' })).toBeFocused();
    // Everything fits, so there is nothing to scroll and no extra stop for Tab.
    await expect(dialog.getByRole('region')).toHaveCount(0);

    // Dismissed, it stays away.
    await dialog.getByRole('button', { name: 'Dismiss' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(badge(pageB, title)).toHaveCount(0);
    await expect(pageB.getByRole('heading', { level: 1, name: 'All documents' })).toBeFocused();
    await pageB.reload();
    await listRead(pageB);
    await expect(rowLink(pageB, title)).toBeVisible();
    await expect(badge(pageB, title)).toHaveCount(0);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test('many long changes fit on a phone', async ({ page }) => {
  test.setTimeout(90_000);
  const title = newTitle();
  await signIn(page, readUsers().ana);
  await createDocument(page, title);
  const documentId = await syncedDocumentId(page);
  await putRows(
    page,
    'rejectedChanges',
    Array.from({ length: 40 }, (_, i) => ({
      mutationId: crypto.randomUUID(),
      documentId,
      op: 'document.update',
      payload: { id: documentId, patch: { title: `${'W'.repeat(198)}${10 + i}` } },
      reason: 'forbidden',
      changedAt: new Date(Date.UTC(2026, 11, 1, 9, i)).toISOString(),
    })),
  );

  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto('/');
  await badge(page, title).click();
  const dialog = page.getByRole('dialog', { name: `Changes not saved to "${title}"` });
  await expect(dialog.getByRole('listitem')).toHaveCount(40);
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  const dismiss = dialog.getByRole('button', { name: 'Dismiss' });
  await expect(dismiss).toBeInViewport({ ratio: 1 });

  // The last one can be read with the keyboard alone, with the buttons still there. The list
  // takes focus itself: not every browser makes a scrolling area focusable.
  const list = dialog.getByRole('region', { name: "Changes that weren't saved" });
  await expect(list).toHaveAttribute('tabindex', '0');
  await expect(dismiss).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(list).toBeFocused();
  await page.keyboard.press('End');
  await expect(dialog.getByRole('listitem').last()).toBeInViewport();
  await expect(dismiss).toBeInViewport({ ratio: 1 });
  await dismiss.click();
  await expect(dialog).toHaveCount(0);
  await expect(badge(page, title)).toHaveCount(0);
});

test('a rejected create can be discarded', async ({ page }) => {
  test.setTimeout(90_000);
  const title = newTitle();
  await signIn(page, readUsers().ana);
  await createDocument(page, title);
  const id = await syncedDocumentId(page);
  // The app never sends a create the server rejects, so the row is written here. The server does
  // have this one, so a pull must not bring it back.
  await page.route(/\/rest\/v1\//, (route) => route.abort());
  await putRows(page, 'documents', [
    { id, syncState: 'conflict', conflictReason: 'invalid', version: 0, changeSeq: null },
  ]);

  // A discard that fails from the list leaves the row, and focus on its badge: until both
  // dialogs have closed, the badge is inert and can't take it.
  await page.goto('/');
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its store below
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (query) {
      if (this.name === 'documents') throw new Error('disk full');
      return remove.call(this, query);
    };
  });
  await badge(page, title).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('alert')).toHaveText(`Couldn't discard "${title}". Try again.`);
  await expect(badge(page, title)).toBeFocused();

  await page.goto(`/documents/${id}`);
  await expect(page.getByText('This document is only on this device')).toBeVisible();
  await expect(page.getByText('Not syncing · changes saved on this device')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
  const details = page.getByRole('button', { name: 'Details' });
  await details.click();
  const dialog = page.getByRole('dialog', { name: `"${title}" isn't saved to the server` });
  const confirmation = page.getByRole('alertdialog', { name: `Discard "${title}"?` });

  // Escape closes one dialog at a time.
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Discard' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(details).toBeFocused();

  await details.click();
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await confirmation.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  await listRead(page);
  await expect(rowLink(page, title)).toHaveCount(0);
});
