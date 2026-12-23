// Task 4.10c: comments on screen, between two people, in Chromium, Firefox and WebKit, and at a
// phone's size. Ana owns the document; Ben comments on it.
import { randomBytes } from 'node:crypto';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  createDocument,
  editorOf,
  highestScrollDuring,
  pageScroll,
  showAllThreads,
  signIn,
} from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

// Each test signs in two people and waits for a sync or two.
test.setTimeout(180_000);

type Scene = {
  contextA: BrowserContext;
  contextB: BrowserContext;
  pageA: Page;
  pageB: Page;
  editorA: Locator;
  editorB: Locator;
  title: string;
};

/** Ana writes two lines and shares them with Ben as `role`, who opens the document. */
async function withBen(
  browser: Browser,
  role: 'commenter' | 'editor',
  run: (scene: Scene) => Promise<void>,
  options: { phoneB?: boolean; browserName?: string; showAll?: boolean } = {},
) {
  const { ana, ben } = readUsers();
  const title = `Comments ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const contextB = await browser.newContext(
    options.phoneB === true
      ? {
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          // Firefox has no mobile emulation; the width alone makes the phone layout.
          ...(options.browserName === 'firefox' ? {} : { isMobile: true }),
        }
      : { viewport: { width: 1600, height: 900 } },
  );
  // Every thread beside the page, as 4.10c showed them, unless a test is about one at a time.
  if (options.showAll ?? true) {
    await showAllThreads(contextA);
    await showAllThreads(contextB);
  }
  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    const editorA = editorOf(pageA, title);
    await editorA.click();
    await pageA.keyboard.type('Hello brave new world');
    await pageA.keyboard.press('Enter');
    await pageA.keyboard.type('Second line');
    await pageA.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = pageA.getByRole('dialog', { name: `Share "${title}"` });
    await dialog.getByRole('searchbox', { name: 'Add people' }).fill(ben.email);
    await dialog
      .getByRole('list', { name: 'Search results' })
      .getByRole('button', { name: `Add ${ben.displayName}` })
      .click();
    await pageA.getByRole('menuitem', { name: `Add as ${role}` }).click();
    await expect(
      dialog.getByRole('list', { name: 'People with access' }).getByText('Waiting to sync'),
    ).toHaveCount(0, { timeout: ONE_SYNC });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    await signIn(pageB, ben);
    await pageB
      .getByRole('list', { name: 'All documents' })
      .getByRole('link', { name: title })
      .click({ timeout: ONE_SYNC });
    const editorB = editorOf(pageB, title);
    await expect(editorB).toContainText('Second line', { timeout: ONE_SYNC });
    await run({ contextA, contextB, pageA, pageB, editorA, editorB, title });
  } finally {
    await contextA.close();
    await contextB.close();
  }
}

/** Selects the first `phrase` in the page, as a drag would, and lets the editor see it. */
async function selectText(page: Page, editor: Locator, phrase: string) {
  await editor.evaluate((element, wanted) => {
    // The page's text, across the nodes highlights and formatting split it into; carets'
    // labels are not text.
    const nodes: { node: Text; start: number }[] = [];
    let text = '';
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      // A read-only page is itself contenteditable="false"; only widgets inside it count.
      const widget = node.parentElement?.closest('[contenteditable="false"]');
      if (widget != null && widget !== element) continue;
      nodes.push({ node: node as Text, start: text.length });
      text += node.textContent ?? '';
    }
    const at = text.indexOf(wanted);
    if (at === -1) throw new Error(`no "${wanted}" in the page`);
    const place = (offset: number) => {
      const found = nodes.findLast(({ start }) => start <= offset);
      if (found === undefined) throw new Error('no text');
      return [found.node, offset - found.start] as const;
    };
    (element as HTMLElement).focus();
    const range = document.createRange();
    range.setStart(...place(at));
    range.setEnd(...place(at + wanted.length));
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, phrase);
  // ProseMirror reads the browser's selection a moment later; WebKit under load takes longer.
  await expect(page.getByRole('button', { name: 'Comment', exact: true })).toHaveAttribute(
    'aria-disabled',
    'false',
    { timeout: 15_000 },
  );
}

/** Starts a thread on `phrase` with `body`, from the toolbar. */
async function comment(page: Page, editor: Locator, phrase: string, body: string) {
  await selectText(page, editor, phrase);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  const field = page.getByRole('textbox', { name: 'Comment', exact: true });
  await field.fill(body);
  await field.press('Control+Enter');
  await expect(page.getByRole('article').filter({ hasText: body })).toBeVisible();
}

/** The comments region, opening the panel when there is no margin. */
async function threads(page: Page): Promise<Locator> {
  const region = page.getByRole('complementary', { name: 'Comments' });
  if (!(await region.isVisible())) {
    await page.getByRole('button', { name: /^Comments, \d+ open$/ }).click();
  }
  await expect(region).toBeVisible();
  return region;
}

/** The highlighted text on the page, all of it. */
const highlighted = (editor: Locator) =>
  editor
    .locator('.comment-highlight')
    .evaluateAll((spans) => spans.map((span) => span.textContent).join(''));

test.describe('on a computer', () => {
  test.skip(({ isMobile }) => isMobile, 'the phone has its own test');

  for (const { layout, width } of [
    { layout: 'the margin', width: 1600 },
    { layout: 'the side panel', width: 1100 },
  ]) {
    test(`selecting a thread far down the page keeps the page where it is, beside ${layout}`, async ({
      page,
    }) => {
      const { ana } = readUsers();
      const title = `Long ${randomBytes(3).toString('hex')}`;
      await page.setViewportSize({ width, height: 900 });
      // The margin and the panel are the Show all threads layouts (4.10f).
      await showAllThreads(page.context());
      await signIn(page, ana);
      await createDocument(page, title);
      const editor = editorOf(page, title);
      await editor.click();
      for (let line = 1; line <= 80; line += 1) {
        await page.keyboard.type(`Line ${line}`);
        await page.keyboard.press('Enter');
      }
      await comment(page, editor, 'Line 69', 'Far down');
      await comment(page, editor, 'Line 70', 'Further down');
      // By position: Playwright's own click scrolls its target first, in WebKit even when it shows.
      const clickMiddle = async (target: Locator) => {
        // Clear of the sticky header and toolbar, so the click needs no scrolling.
        await target.evaluate((element) => {
          element.scrollIntoView({ block: 'center' });
        });
        const box = await target.boundingBox();
        if (box === null) throw new Error('nothing to click');
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      };

      // From the page: the second thread is selected, so a click on the first's highlight
      // changes ?comment=.
      const highlight = editor.locator('.comment-highlight', { hasText: 'Line 69' });
      let url = page.url();
      await highlight.evaluate((element) => {
        element.scrollIntoView({ block: 'center' });
      });
      let before = await pageScroll(page);
      let highest = await highestScrollDuring(page, async () => {
        await clickMiddle(highlight);
        await expect(page).not.toHaveURL(url);
      });
      expect(before).toBeGreaterThan(500);
      expect(highest).toBeGreaterThan(before - 50);

      // From a thread: selecting the other one.
      const card = page.getByRole('article').filter({ hasText: 'Further down' });
      url = page.url();
      await card.evaluate((element) => {
        element.scrollIntoView({ block: 'center' });
      });
      before = await pageScroll(page);
      highest = await highestScrollDuring(page, async () => {
        await clickMiddle(card.getByText('Further down'));
        await expect(page).not.toHaveURL(url);
      });
      // Selecting from the panel brings the highlight into view, which may scroll a little; never
      // to the top.
      expect(highest).toBeGreaterThan(before - 900);
    });
  }

  test('a commenter starts a thread; the owner replies, resolves it, and finds it under Resolved', async ({
    browser,
  }) => {
    await withBen(browser, 'commenter', async ({ pageA, pageB, editorA, editorB }) => {
      // Ben may comment, not edit: a toolbar with only Comment.
      await expect(
        pageB.getByRole('toolbar', { name: 'Formatting' }).getByRole('button'),
      ).toHaveCount(1);
      await comment(pageB, editorB, 'brave new', 'Is this the word?');
      await expect.poll(() => highlighted(editorB)).toBe('brave new');

      await expect.poll(() => highlighted(editorA), { timeout: ONE_SYNC }).toBe('brave new');
      const regionA = await threads(pageA);
      const thread = regionA.getByRole('article').filter({ hasText: 'Is this the word?' });
      await thread.getByRole('button', { name: 'Reply…' }).click();
      await thread.getByRole('textbox', { name: 'Reply' }).fill('Yes, it is');
      await thread.getByRole('button', { name: 'Reply' }).click();
      await expect(pageB.getByRole('article').filter({ hasText: 'Yes, it is' })).toBeVisible({
        timeout: ONE_SYNC,
      });

      await thread.getByRole('button', { name: 'Resolve' }).click();
      await expect.poll(() => highlighted(editorA)).toBe('');
      await expect.poll(() => highlighted(editorB), { timeout: ONE_SYNC }).toBe('');
      const panel = await threads(pageA);
      await panel.getByRole('button', { name: 'Resolved' }).click();
      await expect(panel.getByRole('article').filter({ hasText: 'Yes, it is' })).toBeVisible();
    });
  });

  test('a comment made offline arrives; deleted or typed-over text leaves its thread detached', async ({
    browser,
  }) => {
    await withBen(browser, 'commenter', async ({ contextB, pageA, pageB, editorA, editorB }) => {
      await contextB.setOffline(true);
      await comment(pageB, editorB, 'Second', 'Made offline');
      await contextB.setOffline(false);
      await expect.poll(() => highlighted(editorA), { timeout: ONE_SYNC }).toBe('Second');

      // Ana deletes that text: the thread stays, under its heading, with its quote.
      await selectText(pageA, editorA, 'Second ');
      await pageA.keyboard.press('Delete');
      const gone = (page: Page) =>
        page.getByRole('region', { name: 'Text no longer in the document' });
      await expect(gone(pageA)).toContainText('“Second”');
      await expect(gone(pageB)).toContainText('“Second”', { timeout: ONE_SYNC });

      // Typing over a phrase with a word that shares its first letter detaches its thread too.
      await comment(pageB, editorB, 'brave new', 'About to change');
      await expect.poll(() => highlighted(editorA), { timeout: ONE_SYNC }).toBe('brave new');
      await selectText(pageA, editorA, 'brave new');
      await pageA.keyboard.type('bold');
      await expect(editorA).toContainText('Hello bold world');
      await expect(gone(pageA)).toContainText('“brave new”');
      await expect(gone(pageB)).toContainText('“brave new”', { timeout: ONE_SYNC });
      await expect.poll(() => highlighted(editorB)).toBe('');
    });
  });

  test('a comment and an offline edit before its text: both see the highlight on the same words', async ({
    browser,
  }) => {
    await withBen(browser, 'commenter', async ({ contextA, pageA, pageB, editorA, editorB }) => {
      await contextA.setOffline(true);
      await selectText(pageA, editorA, 'brave');
      await pageA.keyboard.press('ArrowLeft');
      await pageA.keyboard.press('Enter');
      await comment(pageB, editorB, 'brave new', 'Same words?');
      await contextA.setOffline(false);
      // Ana's caret label may sit in the text.
      await expect(editorB.locator('p').nth(1)).toContainText('brave new world', {
        timeout: ONE_SYNC,
      });
      await expect(editorB.locator('p').nth(0)).not.toContainText('brave');
      await expect.poll(() => highlighted(editorA), { timeout: ONE_SYNC }).toBe('brave new');
      await expect.poll(() => highlighted(editorB)).toBe('brave new');
    });
  });
});

test('on a phone, a highlight opens the sheet on its thread, and so does a link to it', async ({
  browser,
  browserName,
}) => {
  await withBen(
    browser,
    'commenter',
    async ({ pageA, pageB, editorA, editorB }) => {
      await comment(pageA, editorA, 'brave new', 'From Ana');
      const highlight = editorB.locator('.comment-highlight').first();
      await expect(highlight).toBeVisible({ timeout: ONE_SYNC });
      await highlight.tap();
      const sheet = pageB.getByRole('dialog', { name: 'Comments' });
      await expect(sheet).toBeVisible();
      const thread = sheet.getByRole('article').filter({ hasText: 'From Ana' });
      await expect(thread).toHaveAttribute('data-selected', '');
      // Tapping text never brings up the keyboard for someone who can't edit it.
      await expect(editorB).toHaveAttribute('contenteditable', 'false');

      const link = pageB.url();
      expect(link).toContain('comment=');
      const page = await pageB.context().newPage();
      await page.goto(link);
      const again = page.getByRole('dialog', { name: 'Comments' });
      await expect(again.getByRole('article').filter({ hasText: 'From Ana' })).toHaveAttribute(
        'data-selected',
        '',
        { timeout: ONE_SYNC },
      );
    },
    { phoneB: true, browserName },
  );
});

test.describe('one thread at a time (4.10f)', () => {
  test('a highlight opens its thread beside it; a reply there reaches the other person', async ({
    browser,
  }) => {
    await withBen(
      browser,
      'commenter',
      async ({ pageA, pageB, editorA, editorB }) => {
        await comment(pageA, editorA, 'brave new', 'From Ana');
        await pageA.keyboard.press('Escape');
        await expect(pageA.locator('.thread-card')).toBeHidden();
        // Nothing beside the page until a thread is opened.
        await expect(pageB.getByRole('complementary', { name: 'Comments' })).toBeHidden();
        // The other person's caret label may sit in the highlight's text.
        const highlight = editorB.locator('.comment-highlight').first();
        await expect(highlight).toBeVisible({ timeout: ONE_SYNC });
        await highlight.click();
        const card = pageB.locator('.thread-card');
        await expect(card.getByRole('article')).toContainText('From Ana');
        await card.getByRole('button', { name: 'Reply…' }).click();
        await card.getByRole('textbox', { name: 'Reply' }).fill('From Ben');
        await card.getByRole('button', { name: 'Reply', exact: true }).click();
        await expect(card.getByRole('article')).toContainText('From Ben');
        // Escape closes it.
        await pageB.keyboard.press('Escape');
        await expect(card).toBeHidden();

        await editorA.locator('.comment-highlight').first().click();
        await expect(pageA.locator('.thread-card').getByRole('article')).toContainText('From Ben', {
          timeout: ONE_SYNC,
        });
      },
      { showAll: false },
    );
  });

  test('in a card, Escape closes only the menu or dialog; a changed edit stays; resolving goes back to the text', async ({
    page,
  }) => {
    const { ana } = readUsers();
    const title = `Card ${randomBytes(3).toString('hex')}`;
    await page.setViewportSize({ width: 1600, height: 900 });
    await signIn(page, ana);
    await createDocument(page, title);
    const editor = editorOf(page, title);
    await editor.click();
    await page.keyboard.type('Hello brave new world');
    // Another thread, listed but not on screen while the card shows this one.
    await comment(page, editor, 'Hello', 'Another');
    await page.keyboard.press('Escape');
    await comment(page, editor, 'brave new', 'Which words?');
    const card = page.locator('.thread-card');
    const more = card.getByRole('button', { name: 'More for this comment' });

    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(more).toBeFocused();

    await more.click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Delete this comment?' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(card).toContainText('Which words?');

    await more.click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    const edit = card.getByRole('textbox', { name: 'Edit comment' });
    await edit.fill('These words?');
    await editor.getByText('world').click();
    await expect(edit).toHaveValue('These words?');
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(card).toContainText('These words?');
    await expect(more).toBeFocused();

    await card.getByRole('button', { name: 'Resolve' }).click();
    await expect(card).toHaveCount(0);
    await expect(editor).toBeFocused();

    // Reopening it takes it out of Resolved, and focus with it: on to the text, or on a phone,
    // where the sheet covers the text, to the sheet.
    const region = await threads(page);
    await region.getByRole('button', { name: 'Resolved', exact: true }).click();
    await region.getByRole('button', { name: 'Reopen' }).click();
    await expect(region).toContainText('No resolved comments');
    await expect(editor).toBeFocused();
    await region.getByRole('button', { name: 'Open', exact: true }).click();
    await region
      .getByRole('article')
      .filter({ hasText: 'These words?' })
      .getByRole('button', { name: 'Resolve' })
      .click();
    await region.getByRole('button', { name: 'Close comments' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    // Focus went on to the other thread, which selected it: a sheet opens with only that one.
    const sheet = page.getByRole('complementary', { name: 'Comments' });
    await sheet.getByRole('button', { name: 'All comments' }).click();
    await sheet.getByRole('button', { name: 'Resolved', exact: true }).click();
    await sheet.getByRole('button', { name: 'Reopen' }).click();
    await expect(sheet).toContainText('No resolved comments');
    await expect(page.locator('dialog.comments-sheet')).toBeFocused();
  });

  for (const width of [1600, 1000]) {
    test(`commenting far down a page ${width}px wide doesn't scroll away from the text`, async ({
      page,
    }) => {
      const title = `Far ${randomBytes(3).toString('hex')}`;
      await page.setViewportSize({ width, height: 800 });
      await signIn(page, readUsers().ana);
      await createDocument(page, title);
      const editor = editorOf(page, title);
      await editor.click();
      for (let line = 1; line <= 40; line += 1) {
        await page.keyboard.insertText(`Line ${line}`);
        if (line < 40) await page.keyboard.press('Enter');
      }
      await page.keyboard.press('Shift+Home');
      const before = await pageScroll(page);
      expect(before).toBeGreaterThan(500);
      const highest = await highestScrollDuring(page, async () => {
        await page
          .getByRole('toolbar', { name: 'Formatting' })
          .getByRole('button', { name: 'Comment', exact: true })
          .click();
        await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toBeFocused();
      });
      expect(highest).toBeGreaterThan(before - 50);
      const composer = page.locator('.comment-new');
      await expect(composer.getByRole('textbox')).toBeInViewport({ ratio: 1 });

      // Two buttons with room between them: each is rounded on both sides.
      for (const name of ['Comment', 'Cancel']) {
        const corners = await composer
          .getByRole('button', { name, exact: true })
          .evaluate((button) => {
            const style = getComputedStyle(button);
            return [
              style.borderTopLeftRadius,
              style.borderTopRightRadius,
              style.borderBottomRightRadius,
              style.borderBottomLeftRadius,
            ];
          });
        expect(new Set(corners).size, name).toBe(1);
        expect(corners[0]).not.toBe('0px');
      }
    });
  }

  test('deleting a thread’s text says it moved to Lost; Undo brings it back', async ({ page }) => {
    const { ana } = readUsers();
    const title = `Lost ${randomBytes(3).toString('hex')}`;
    await page.setViewportSize({ width: 1600, height: 900 });
    await signIn(page, ana);
    await createDocument(page, title);
    const editor = editorOf(page, title);
    await editor.click();
    await page.keyboard.type('Hello brave new world');
    await comment(page, editor, 'brave new', 'About to go');
    await page.keyboard.press('Escape');
    // Yjs makes edits less than half a second apart one undo step; a person is never this quick.
    await page.waitForTimeout(600);

    const status = page.getByRole('status').filter({ hasText: 'moved to Lost' });
    await selectText(page, editor, 'brave new');
    await page.keyboard.press('Delete');
    await expect(status).toHaveText('Thread moved to Lost.Undo');
    await status.getByRole('button', { name: 'Undo' }).click();
    await expect(editor).toContainText('Hello brave new world');
    await expect.poll(() => highlighted(editor)).toBe('brave new');
    await expect(status).toBeHidden();

    // Undoing an edit that only moved the text says nothing: the thread is still there.
    await editor.getByText('Hello brave new world').click();
    await page.keyboard.press('ControlOrMeta+Alt+1');
    await expect(editor.getByRole('heading', { name: 'Hello brave new world' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(editor.getByRole('heading')).toHaveCount(0);
    await expect.poll(() => highlighted(editor)).toBe('brave new');
    await expect(status).toBeHidden();

    // Again: it takes no focus, and typing on ends it.
    await selectText(page, editor, 'brave new');
    await page.keyboard.press('Delete');
    await expect(status).toBeVisible();
    await page.keyboard.type('X');
    await expect(editor).toContainText('Hello X world');
    await expect(status).toBeHidden();
  });

  test('Show all threads brings the margin back, and stays on after a reload', async ({ page }) => {
    const { ana } = readUsers();
    const title = `Show all ${randomBytes(3).toString('hex')}`;
    await page.setViewportSize({ width: 1600, height: 900 });
    await signIn(page, ana);
    await createDocument(page, title);
    const editor = editorOf(page, title);
    await editor.click();
    await page.keyboard.type('Hello brave new world');
    await comment(page, editor, 'brave new', 'In the margin');
    await page.keyboard.press('Escape');
    const region = page.getByRole('complementary', { name: 'Comments' });
    await expect(region).toBeHidden();

    await page.getByRole('button', { name: /^Comments, \d+ open$/ }).click();
    await region.getByRole('switch', { name: 'Show all threads' }).check();
    await region.getByRole('button', { name: 'Close comments' }).click();
    // The margin: the region is there with the panel closed.
    await expect(region).toBeVisible();
    await expect(region.getByRole('article')).toContainText('In the margin');

    await expect(editor).toContainText('Hello brave new world');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: 45_000 });
    await page.reload();
    await expect(editorOf(page, title)).toContainText('Hello brave new world');
    await expect(region.getByRole('article')).toContainText('In the margin');
  });

  test('on a phone, a highlight opens a sheet with only its thread; All comments shows the rest', async ({
    browser,
    browserName,
  }) => {
    await withBen(
      browser,
      'commenter',
      async ({ pageA, pageB, editorA, editorB }) => {
        await comment(pageA, editorA, 'brave new', 'From Ana');
        await pageA.keyboard.press('Escape');
        await comment(pageA, editorA, 'Second', 'Another');
        // In the page's order: "brave new", then "Second".
        await expect(editorB.locator('.comment-highlight')).toHaveCount(2, { timeout: ONE_SYNC });
        const highlight = editorB.locator('.comment-highlight').first();
        await highlight.tap();
        const sheet = pageB.getByRole('dialog', { name: 'Comments' });
        await expect(sheet.getByRole('article')).toHaveCount(1);
        await expect(sheet.getByRole('article')).toContainText('From Ana');
        await sheet.getByRole('button', { name: 'All comments' }).click();
        await expect(sheet.getByRole('article')).toHaveCount(2);

        // Escape in a reply closes only the reply.
        await sheet.getByRole('button', { name: 'Reply…' }).first().click();
        const reply = sheet.getByRole('textbox', { name: 'Reply' });
        await expect(reply).toBeFocused();
        await pageB.keyboard.press('Escape');
        await expect(reply).toHaveCount(0);
        await expect(sheet).toBeVisible();
        // A drag from the sheet onto the backdrop, as when selecting text, leaves it open.
        const box = await sheet.boundingBox();
        if (box === null) throw new Error('no sheet');
        await pageB.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await pageB.mouse.down();
        await pageB.mouse.move(box.x + box.width / 2, box.y / 2);
        await pageB.mouse.up();
        await expect(sheet).toBeVisible();
        // Escape on the sheet closes it, and the Comments button gets focus back.
        await sheet.getByRole('button', { name: 'Lost' }).focus();
        await pageB.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(pageB.getByRole('button', { name: /^Comments/ })).toBeFocused();
      },
      { phoneB: true, browserName, showAll: false },
    );
  });
});
