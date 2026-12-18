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
import { createDocument, editorOf, signIn } from './app';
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
  options: { phoneB?: boolean; browserName?: string } = {},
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
