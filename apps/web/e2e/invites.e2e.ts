// Task 4.5 end to end: A invites an address with no account; its owner signs in for the first
// time and finds the document at once, and A sees them move from invited to having access.
import { randomBytes } from 'node:crypto';
import { createConfirmedUser, localProject } from '@coauthor/server/local-stack';
import { expect, test } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;
// Well under the 30-second interval: the document must come with the sync that accepting the
// invite asks for, not with the next one on the clock.
const PROMPTLY = 10_000;

test('an invited person gets the document when they first sign in', async ({ browser }) => {
  test.setTimeout(150_000);
  const { ana } = readUsers();
  const tag = randomBytes(4).toString('hex');
  const title = `Invite ${tag}`;
  const invited = {
    email: `e2e-invited-${tag}@example.com`,
    password: randomBytes(18).toString('base64url'),
    displayName: `Ida ${tag}`,
  };
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    await expect(editorOf(pageA, title)).toBeVisible();
    await pageA.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = pageA.getByRole('dialog', { name: `Share "${title}"` });
    const pending = dialog.getByRole('list', { name: 'Pending invites' });
    await dialog.getByRole('searchbox', { name: 'Add people' }).fill(invited.email);
    // Until the new document's create has synced, the server can't take an invite for it, and
    // the app says to try again.
    await expect(async () => {
      await dialog.getByRole('button', { name: `Invite ${invited.email}` }).click();
      await pageA.getByRole('menuitem', { name: 'Invite as editor' }).click();
      await expect(pending.getByText(invited.email)).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: ONE_SYNC });

    await createConfirmedUser(localProject(), invited);
    // Slowed, so the sync that sign-in starts is over before the invite is accepted: the order
    // a slow network can give, and the one that used to leave the list empty.
    await pageB.route('**/rest/v1/rpc/accept_pending_invites', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await route.continue();
    });
    await signIn(pageB, invited);
    await pageB
      .getByRole('list', { name: 'All documents' })
      .getByRole('link', { name: title })
      .click({ timeout: PROMPTLY });
    await expect(editorOf(pageB, title)).toHaveAttribute('contenteditable', 'true');

    await expect(
      dialog.getByRole('list', { name: 'People with access' }).getByText(invited.displayName),
    ).toBeVisible({ timeout: ONE_SYNC });
    await expect(pending).toHaveCount(0);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
