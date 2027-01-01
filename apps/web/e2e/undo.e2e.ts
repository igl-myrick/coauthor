// Undoing the first thing written in a new document leaves it empty and editable, for the person
// who wrote it and for someone else who has it open.
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createDocument, editorOf, openFromList, shareWith, signIn } from './app';
import { readUsers } from './users';

// One wait for a sync can take longer than the usual 30 seconds for a whole test.
test.setTimeout(150_000);

test('undoing the first text in a new document leaves it editable', async ({ browser }) => {
  const { ana, ben } = readUsers();
  const title = `First undo ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    await shareWith(pageA, title, ben, 'editor');
    await signIn(pageB, ben);
    await openFromList(pageB, title);
    const editorA = editorOf(pageA, title);
    const editorB = editorOf(pageB, title);

    await editorA.click();
    await pageA.keyboard.insertText('First words');
    // Not the exact text: each page also shows the other person's name at their caret.
    await expect(editorB).toContainText('First words');

    await pageA.keyboard.press('ControlOrMeta+z');
    await expect(editorA).not.toContainText('First words');
    await expect(editorB).not.toContainText('First words');

    // Typing on works at once, on both sides. A locked editor would take none of it.
    await pageA.keyboard.insertText('From Ana.');
    await expect(editorB).toContainText('From Ana.');
    await editorB.click();
    await pageB.keyboard.press('ControlOrMeta+End');
    await pageB.keyboard.insertText(' From Ben.');
    await expect(editorA).toContainText('From Ana. From Ben.');
    for (const page of [pageA, pageB]) {
      await expect(page.getByText('Update coauthor to keep editing')).toHaveCount(0);
    }
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
