// Task 4.3: when Ana changes Ben's access while he has the document open, his editor follows
// at once, through the server (spec §7.2), not on the next metadata pull.
import { randomBytes } from 'node:crypto';
import { ADMIN_DATABASE_URL, setLocalGrant } from '@coauthor/server/local-stack';
import { expect, test, type BrowserContext, type WebSocketRoute } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { E2E_COLLAB_PORT } from './ports';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;
// Well under a pull, so only the server's answer can explain the change.
const AT_ONCE = 5000;

/**
 * Lets a test cut the context's connection to the collab server and keep it cut. `setOffline`
 * leaves an open socket up until its keep-alive gives up, about 30 seconds later.
 */
async function collabConnection(context: BrowserContext) {
  let cut = false;
  const open = new Set<WebSocketRoute>();
  await context.routeWebSocket(new RegExp(`:${E2E_COLLAB_PORT}`), async (socket) => {
    if (cut) {
      await socket.close();
      return;
    }
    socket.connectToServer();
    open.add(socket);
  });
  return {
    cut: async () => {
      cut = true;
      for (const socket of open) await socket.close();
      open.clear();
    },
    restore: () => {
      cut = false;
    },
  };
}

test("Ben's access changes while he has the document open", async ({ browser }) => {
  const { ana, ben } = readUsers();
  const TITLE = `Access changes ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const collabB = await collabConnection(contextB);
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    // Ana creates the document and shares it with Ben as an editor.
    await signIn(pageA, ana);
    await createDocument(pageA, TITLE);
    await editorOf(pageA, TITLE).click();
    await pageA.keyboard.type('Line from Ana.');
    await pageA.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = pageA.getByRole('dialog', { name: `Share "${TITLE}"` });
    await dialog.getByRole('searchbox', { name: 'Add people' }).fill(ben.email);
    await dialog
      .getByRole('list', { name: 'Search results' })
      .getByRole('button', { name: `Add ${ben.displayName}` })
      .click();
    await pageA.getByRole('menuitem', { name: 'Add as editor' }).click();
    const withAccess = dialog.getByRole('list', { name: 'People with access' });
    await expect(withAccess.getByText('Waiting to sync')).toHaveCount(0, { timeout: ONE_SYNC });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    // Ben opens it and writes.
    await signIn(pageB, ben);
    await pageB
      .getByRole('list', { name: 'All documents' })
      .getByRole('link', { name: TITLE })
      .click({ timeout: ONE_SYNC });
    const editorB = editorOf(pageB, TITLE);
    await expect(editorB).toContainText('Line from Ana.', { timeout: ONE_SYNC });
    await editorB.click();
    await pageB.keyboard.press('ControlOrMeta+End');
    await pageB.keyboard.type(' And Ben.');
    await expect(editorOf(pageA, TITLE)).toContainText('And Ben.');
    await expect(editorB).toHaveAttribute('contenteditable', 'true');

    // Ana makes Ben a viewer: his editor locks. No pull gets through to his device, so only
    // the server's answer says so.
    await contextB.route('**/rpc/pull_changes*', (route) => route.abort());
    await setLocalGrant(ADMIN_DATABASE_URL, {
      documentTitle: TITLE,
      email: ben.email,
      role: 'viewer',
    });
    await expect(editorB).toHaveAttribute('contenteditable', 'false', { timeout: AT_ONCE });
    await expect(pageB.getByText('You can view this document')).toBeVisible({ timeout: AT_ONCE });

    // Losing the connection doesn't unlock it.
    await collabB.cut();
    await expect(pageB.getByText('Offline · changes saved on this device')).toBeVisible();
    // Time for a wrong unlock to land; what is checked next is that nothing changes.
    await pageB.waitForTimeout(500);
    await editorB.click();
    await pageB.keyboard.type('Typed offline.');
    await expect(editorB).toHaveAttribute('contenteditable', 'false');
    await expect(editorB).not.toContainText('Typed offline.');
    await expect(pageB.getByText('You can view this document')).toBeVisible();
    await contextB.unroute('**/rpc/pull_changes*');
    collabB.restore();
    await expect(pageB.getByText('Up to date', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    // Ana removes Ben.
    await setLocalGrant(ADMIN_DATABASE_URL, { documentTitle: TITLE, email: ben.email, role: null });
    await expect(pageB.getByText("You don't have access to this document")).toBeVisible({
      timeout: AT_ONCE,
    });
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
