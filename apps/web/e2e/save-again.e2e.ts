// Task 5.16 end to end: a device that is really full (save again design). Unit and live tests fail
// saves by hand; this one fills the browser's storage. Chromium only: the limit is set through its
// debugging protocol.
import { randomBytes } from 'node:crypto';
import { chromium, expect, test, type Page } from '@playwright/test';
import {
  addLine,
  createDocument,
  documentStatus,
  editorOf,
  goToList,
  newUser,
  offlineSwitch,
  openFromList,
  signIn,
} from './app';

test.setTimeout(180_000);

// A page's first load, as in signIn: the development build loads its files one by one.
const FIRST_LOAD = 20_000;
const LIMIT = 30 * 1024 * 1024;
const NOT_SAVED =
  "Couldn't save changes on this device. Keep the app open and go online to sync them.";

const newTitle = (name: string) => `${name} ${randomBytes(3).toString('hex')}`;

/** Fills the storage left with a database of its own, down to where not even one letter fits. */
const fillDevice = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('filler', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('rows', { autoIncrement: true });
      open.onsuccess = () => {
        resolve(open.result);
      };
      open.onerror = () => {
        reject(new Error('Opening the filler failed'));
      };
    });
    const fits = (size: number) =>
      new Promise<boolean>((resolve) => {
        const row = new Uint8Array(size);
        // Random, as Chromium compresses. It gives 64 KB at a time.
        for (let at = 0; at < size; at += 65536)
          crypto.getRandomValues(row.subarray(at, at + 65536));
        const writing = db.transaction('rows', 'readwrite');
        writing.objectStore('rows').add(row);
        writing.oncomplete = () => {
          resolve(true);
        };
        writing.onabort = () => {
          resolve(false);
        };
      });
    for (let size = 1 << 20; size >= 64; size >>= 2) while (await fits(size));
    db.close();
  });

const makeRoom = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const deleting = indexedDB.deleteDatabase('filler');
        deleting.onsuccess = () => {
          resolve();
        };
        deleting.onerror = () => {
          reject(new Error('Deleting the filler failed'));
        };
      }),
  );

test("an edit a full device couldn't save survives leaving the document", async ({
  baseURL,
}, testInfo) => {
  if (baseURL === undefined) throw new Error('No baseURL');
  // The contexts tests usually get never enforce a limit.
  const context = await chromium.launchPersistentContext(testInfo.outputPath('profile'), {
    baseURL,
  });
  try {
    const network = await offlineSwitch(context);
    const page = await context.newPage();
    // Before the app writes anything: Chromium remembers how much room it saw.
    const debugging = await context.newCDPSession(page);
    await debugging.send('Storage.overrideQuotaForOrigin', { origin: baseURL, quotaSize: LIMIT });

    const user = await newUser();
    const [title, otherTitle] = [newTitle('Full'), newTitle('Other')];
    await signIn(page, user);
    await createDocument(page, otherTitle);
    await goToList(page);
    await createDocument(page, title);
    await addLine(page, editorOf(page, title), 'saved before');
    await expect(documentStatus(page)).toHaveText('Saved');
    const secondTab = await context.newPage();
    await secondTab.goto(page.url());
    await expect(editorOf(secondTab, title)).toContainText('saved before', { timeout: FIRST_LOAD });
    await expect(documentStatus(secondTab)).toHaveText('Saved');

    await network.goOffline(page);
    await fillDevice(page);
    await addLine(page, editorOf(page, title), 'typed when full');
    const banner = page.getByRole('alert').filter({ hasText: NOT_SAVED });
    await expect(banner).toBeVisible();

    // To another document and back.
    await goToList(page);
    await openFromList(page, otherTitle);
    await expect(editorOf(page, otherTitle)).toBeVisible();
    await expect(banner).toBeHidden();
    await goToList(page);
    await openFromList(page, title);
    await expect(editorOf(page, title)).toContainText('typed when full');
    await expect(banner).toBeVisible();

    // The browser asks before the tab closes.
    const asked = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const question = await asked;
    expect(question.type()).toBe('beforeunload');
    await question.dismiss();
    await expect(editorOf(page, title)).toContainText('typed when full');

    // Offline, the second tab can only get the edit from the device.
    await expect(editorOf(secondTab, title)).not.toContainText('typed when full');
    await makeRoom(page);
    await expect(banner).toBeHidden({ timeout: 45_000 });
    await expect(editorOf(secondTab, title)).toContainText('typed when full');
    await expect(documentStatus(page)).toHaveText('Offline · changes saved on this device');

    // Nothing to ask about any more.
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type());
      void dialog.accept();
    });
    const closed = page.waitForEvent('close');
    await page.close({ runBeforeUnload: true });
    await closed;
    expect(dialogs).toEqual([]);
  } finally {
    await context.close();
  }
});
