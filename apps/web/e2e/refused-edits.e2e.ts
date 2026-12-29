// Task 5.3 end to end: edits made offline by someone whose role was lowered meanwhile never reach
// anyone else. The document goes back to the server's version by itself, and the edits can be
// saved as a new document, if copying is on.
import { randomBytes } from 'node:crypto';
import { ADMIN_DATABASE_URL, setLocalGrant } from '@coauthor/server/local-stack';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import {
  addLine,
  chooseAction,
  closeShareDialog,
  confirmAction,
  createDocument,
  editorOf,
  goToList,
  offlineSwitch,
  openFromList,
  openList,
  rowLink,
  shareWith,
  signIn,
  signOut,
  whereSaved,
} from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;
// The new role comes with one sync, and a reset that failed starts again after 30 seconds.
const RESET = 2 * ONE_SYNC;

// Each test signs in two people and waits for several syncs.
test.setTimeout(300_000);

const BY_ANA = 'Line from Ana';
const MEANWHILE = 'Written by Ana meanwhile';
const REFUSED = 'Written offline by Ben';

type Scene = {
  pageA: Page;
  pageB: Page;
  editorA: Locator;
  editorB: Locator;
  title: string;
  /** Changes Ben's role on the server, as Ana would. */
  setRole: (role: 'editor' | 'viewer') => Promise<void>;
  goOnline: () => Promise<void>;
};

/**
 * Ana shares a document with Ben as an editor. He opens it, goes offline and adds a line, and she
 * adds one too, which he can't have yet. Both still have it open.
 */
async function withBenOffline(
  browser: Browser,
  { copying }: { copying: boolean },
  run: (scene: Scene) => Promise<void>,
): Promise<void> {
  const { ana, ben } = readUsers();
  const title = `Refused edits ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  try {
    const networkB = await offlineSwitch(contextB);
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    const editorA = editorOf(pageA, title);
    await editorA.click();
    await pageA.keyboard.type(BY_ANA);
    // Before sharing: changes reach the server in order, so once it has the share it has this.
    if (!copying) await turnCopyingOff(pageA, title);
    await shareWith(pageA, title, ben, 'editor');
    await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    await signIn(pageB, ben);
    await openFromList(pageB, title);
    const editorB = editorOf(pageB, title);
    await expect(editorB).toContainText(BY_ANA, { timeout: ONE_SYNC });
    await expect(pageB.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    await networkB.goOffline(pageB);
    await addLine(pageB, editorB, REFUSED);
    await addLine(pageA, editorA, MEANWHILE);
    // So that his device gets it as soon as it is back. "Saved" may still be about her first line.
    await expect
      .poll(() => whereSaved(pageA, MEANWHILE), { timeout: ONE_SYNC })
      .toBe('on the server');

    await run({
      pageA,
      pageB,
      editorA,
      editorB,
      title,
      setRole: (role) =>
        setLocalGrant(ADMIN_DATABASE_URL, { documentTitle: title, email: ben.email, role }),
      goOnline: networkB.goOnline,
    });
  } finally {
    await contextA.close();
    await contextB.close();
  }
}

async function turnCopyingOff(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Share "${title}"` });
  // It shows the stored setting, so it turns off once the write lands, just after the click.
  const setting = dialog.getByRole('checkbox', { name: 'Let people with access make a copy' });
  await setting.click();
  await expect(setting).not.toBeChecked();
  await closeShareDialog(dialog);
}

const banner = (page: Page) => page.getByText("Some of your changes weren't saved");
const badge = (page: Page, title: string) =>
  page.getByRole('button', { name: `Not saved: "${title}"` });
const notSavedDialog = (page: Page, title: string) =>
  page.getByRole('dialog', { name: `Changes not saved to "${title}"` });
const saveButton = (dialog: Locator) =>
  dialog.getByRole('button', { name: 'Save as a new document' });

/** Ben's document shows the server's version, locked, and says that something wasn't saved. */
async function expectReset(page: Page, editor: Locator): Promise<void> {
  await expect(banner(page)).toBeVisible({ timeout: RESET });
  await expect(editor).toContainText(MEANWHILE, { timeout: ONE_SYNC });
  await expect(editor).toContainText(BY_ANA);
  await expect(editor).not.toContainText(REFUSED);
  await expect(editor).toHaveAttribute('contenteditable', 'false');
}

test('offline edits by an editor made viewer never land, and can be saved as a new document', async ({
  browser,
}) => {
  await withBenOffline(browser, { copying: true }, async (scene) => {
    const { pageA, pageB, editorA, editorB, title, setRole, goOnline } = scene;
    await setRole('viewer');
    await goOnline();
    await expectReset(pageB, editorB);

    // Saved, his line is in a document of his own, with everything else he saw.
    await pageB.getByRole('button', { name: 'Details' }).click();
    const dialog = notSavedDialog(pageB, title);
    await expect(
      dialog.getByText("Couldn't save your offline changes to this document."),
    ).toBeVisible();
    await expect(dialog.getByText('Your role was changed to viewer.')).toBeVisible();
    await saveButton(dialog).click();
    const copy = editorOf(pageB, `Copy of ${title}`);
    await expect(copy).toContainText(REFUSED, { timeout: ONE_SYNC });
    await expect(copy).toContainText(BY_ANA);
    await expect(copy).toContainText(MEANWHILE);
    await expect(copy).toHaveAttribute('contenteditable', 'true');
    await expect(dialog).toHaveCount(0);

    // An editor again, he writes in the first document. Ana gets that line, and so everything his
    // device had to send before it: the refused one isn't there.
    await setRole('editor');
    await goToList(pageB);
    await openFromList(pageB, title);
    await expect(editorB).toHaveAttribute('contenteditable', 'true', { timeout: ONE_SYNC });
    await expect(banner(pageB)).toHaveCount(0);
    await addLine(pageB, editorB, 'Written as an editor again');
    await expect(editorA).toContainText('Written as an editor again', { timeout: ONE_SYNC });
    await expect(editorA).not.toContainText(REFUSED);
    await expect(editorB).not.toContainText(REFUSED);
    await pageA.reload();
    await expect(editorA).toContainText('Written as an editor again', { timeout: ONE_SYNC });
    await expect(editorA).not.toContainText(REFUSED);
  });
});

test('with copying off, refused edits are only explained', async ({ browser }) => {
  await withBenOffline(browser, { copying: false }, async (scene) => {
    const { pageB, editorB, title, setRole, goOnline } = scene;
    await setRole('viewer');
    await goOnline();
    await expectReset(pageB, editorB);

    await goToList(pageB);
    await badge(pageB, title).click();
    const dialog = notSavedDialog(pageB, title);
    await expect(
      dialog.getByText(
        "Your role was changed to viewer. The owner has turned off copying, so your changes can't be saved as a new document.",
      ),
    ).toBeVisible();
    await expect(saveButton(dialog)).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Dismiss' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(badge(pageB, title)).toHaveCount(0);
  });
});

test('refused edits in a closed document are set aside without opening it', async ({ browser }) => {
  await withBenOffline(browser, { copying: true }, async (scene) => {
    const { pageB, editorB, title, setRole, goOnline } = scene;
    await goToList(pageB);
    await expect(
      pageB.getByRole('main').getByRole('link', { name: title, exact: true }),
    ).toBeVisible();
    await expect(badge(pageB, title)).toHaveCount(0);
    await setRole('viewer');
    await goOnline();
    await expect(badge(pageB, title)).toBeVisible({ timeout: RESET });

    await badge(pageB, title).click();
    const dialog = notSavedDialog(pageB, title);
    await expect(saveButton(dialog)).toHaveAttribute('aria-disabled', 'false');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);

    await openFromList(pageB, title);
    await expectReset(pageB, editorB);
  });
});

test('edits set aside from a document in Trash are kept until it is restored', async ({
  browser,
}) => {
  await withBenOffline(browser, { copying: true }, async (scene) => {
    const { pageA, pageB, editorB, title, setRole, goOnline } = scene;
    await setRole('viewer');
    await goOnline();
    await expectReset(pageB, editorB);

    await openList(pageA, 'All documents');
    await confirmAction(pageA, title, 'Move to trash');
    await expect(
      pageB.getByText(
        "You have unsaved changes to it on this device. If it's restored, you can save them as a new document.",
      ),
    ).toBeVisible({ timeout: ONE_SYNC });
    await expect(editorB).toHaveCount(0);

    await signOut(pageB);
    const question = pageB.getByRole('alertdialog', { name: 'Sign out?' });
    await expect(
      question.getByRole('list', { name: /set aside from this document\. It's in Trash/ }),
    ).toHaveText(title);
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);

    await openList(pageA, 'Trash');
    await chooseAction(pageA, title, 'Restore');
    await expect(rowLink(pageA, title)).toHaveCount(0);
    await expect(banner(pageB)).toBeVisible({ timeout: ONE_SYNC });
    await pageB.getByRole('button', { name: 'Details' }).click();
    await saveButton(notSavedDialog(pageB, title)).click();
    await expect(editorOf(pageB, `Copy of ${title}`)).toContainText(REFUSED, {
      timeout: ONE_SYNC,
    });
  });
});
