// Milestone 2's "done when": A signs in, creates a document, shares it with B as an editor,
// and both edit it together in real time in two browsers, seeing each other there (4.1b).
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { E2E_COLLAB_PORT, E2E_WEB_PORT } from './ports';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;
const COLLAB_URL = `ws://127.0.0.1:${E2E_COLLAB_PORT}`;
// Vite's own hot-reload socket, which is not the app's.
const VITE_SOCKET = `ws://127.0.0.1:${E2E_WEB_PORT}`;

test('A shares a document with B and both edit it live', async ({ browser }) => {
  const { ana, ben } = readUsers();
  // Its own title per attempt: a retry or a repeat signs in the same two users.
  const TITLE = `Walking skeleton ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    // Every socket the app opens, so the test can prove it used the e2e collab server and not
    // one named in a developer's .env.local.
    const sockets: string[] = [];
    for (const page of [pageA, pageB]) {
      page.on('websocket', (socket) => {
        if (!socket.url().startsWith(VITE_SOCKET)) sockets.push(socket.url());
      });
    }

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
    await pageA.getByRole('menuitem', { name: 'Add as editor' }).click();
    const withAccess = dialog.getByRole('list', { name: 'People with access' });
    await expect(
      withAccess.getByRole('listitem').filter({ hasText: ben.displayName }),
    ).toContainText('Editor');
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

    // Presence (task 4.1b): each sees the other here now, and B sees A's caret with A's name.
    await expect(pageA.getByRole('img', { name: `Here now: ${ben.displayName}` })).toBeVisible();
    await expect(pageB.getByRole('img', { name: `Here now: ${ana.displayName}` })).toBeVisible();
    await expect(
      pageB.locator('.presence-caret').filter({ hasText: ana.displayName }),
    ).toBeVisible();

    // A's second tab: B sees both of A's carets; A sees neither as someone else's.
    const secondTab = await contextA.newPage();
    await secondTab.goto(pageA.url());
    const editorA2 = editorOf(secondTab, TITLE);
    await expect(editorA2).toContainText('Second line from Ana.');
    await editorA2.click();
    const caretsOfA = (page: Page) =>
      page.locator('.presence-caret').filter({ hasText: ana.displayName });
    await expect(caretsOfA(pageB)).toHaveCount(2);
    await expect(secondTab.getByRole('img', { name: /^Here now: / })).toBeVisible();
    await expect(secondTab.locator('.presence-caret').first()).toBeVisible();
    await expect(caretsOfA(secondTab)).toHaveCount(0);
    await expect(caretsOfA(pageA)).toHaveCount(0);
    await secondTab.close();

    expect(sockets.length).toBeGreaterThan(0);
    for (const url of sockets) expect(url.startsWith(COLLAB_URL), url).toBe(true);

    // A leaves: after the 3-second hold, B no longer shows A.
    await pageA.close();
    await expect(pageB.getByRole('img', { name: `Here now: ${ana.displayName}` })).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(pageB.locator('.presence-caret')).toHaveCount(0);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
