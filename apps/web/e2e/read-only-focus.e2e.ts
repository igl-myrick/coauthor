// Task 4.10a: someone who can't edit can still read with the keyboard, select and copy, and
// others see where they are. Where `Selection.modify` moves is each browser's own, so this runs
// in Chromium and Firefox.
import { randomBytes } from 'node:crypto';
import { ADMIN_DATABASE_URL, setLocalGrant } from '@coauthor/server/local-stack';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

// Each test signs in two people and waits for a sync or two.
test.setTimeout(120_000);

type Scene = { pageA: Page; pageB: Page; editorA: Locator; editorB: Locator; title: string };

/** Ana writes two lines and shares them with Ben as a viewer, who opens the document. */
async function withViewer(browser: Browser, run: (scene: Scene) => Promise<void>) {
  const { ana, ben } = readUsers();
  const title = `Read only ${randomBytes(3).toString('hex')}`;
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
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
    await pageA.getByRole('menuitem', { name: 'Add as viewer' }).click();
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
    await expect(pageB.getByText('You can view this document')).toBeVisible();
    await run({ pageA, pageB, editorA, editorB, title });
  } finally {
    await contextA.close();
    await contextB.close();
  }
}

/** Reaches the page as a keyboard user does. */
async function tabInto(page: Page, editor: Locator) {
  const focused = () => editor.evaluate((element) => element === document.activeElement);
  for (let presses = 0; presses < 25 && !(await focused()); presses++) {
    await page.keyboard.press('Tab');
  }
  await expect(editor).toBeFocused();
}

/**
 * Puts someone who can edit at the start of the document. ProseMirror ignores a jump there just
 * after focus, so this repeats it until it has taken.
 */
async function goToStart(page: Page, editor: Locator) {
  await editor.click();
  await expect(async () => {
    await page.keyboard.press('Control+Home');
    const start = await editor.evaluate((element) => {
      const selection = document.getSelection();
      return (
        selection?.focusOffset === 0 &&
        element.querySelector('p')?.contains(selection.focusNode) === true
      );
    });
    expect(start).toBe(true);
    await page.waitForTimeout(250);
  }).toPass();
  await page.keyboard.press('Control+Home');
}

/** The selected text. Word moves take in the space after a word in some browsers. */
const selected = (page: Page) =>
  page.evaluate(() => (document.getSelection()?.toString() ?? '').trim());

const paragraphs = (editor: Locator) => editor.locator('p').allTextContents();

async function topOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('not on the page');
  return box.y;
}

test('a viewer reads, selects and copies with the keyboard, and changes nothing', async ({
  browser,
}) => {
  await withViewer(browser, async ({ pageA, pageB, editorA, editorB }) => {
    await tabInto(pageB, editorB);
    await expect(editorB).toHaveAttribute('aria-readonly', 'true');

    // Words, and no further than the document's own start.
    await pageB.keyboard.press('Control+Home');
    await pageB.keyboard.press('ArrowUp');
    await pageB.keyboard.press('ArrowLeft');
    await pageB.keyboard.press('Control+Shift+ArrowRight');
    expect(await selected(pageB)).toBe('Hello');
    await pageB.keyboard.press('Control+Shift+ArrowRight');
    await pageB.keyboard.press('Control+Shift+ArrowRight');
    expect(await selected(pageB)).toBe('Hello brave new');
    // The whole document, and nothing around it.
    await pageB.keyboard.press('Control+a');
    expect((await selected(pageB)).split(/\s*\n\s*/)).toEqual([
      'Hello brave new world',
      'Second line',
    ]);

    // A line, copied.
    await pageB.keyboard.press('Control+End');
    await pageB.keyboard.press('Shift+Home');
    expect(await selected(pageB)).toBe('Second line');
    await pageB.evaluate(() => {
      document.addEventListener('copy', (event) => {
        document.body.dataset['copied'] = event.clipboardData?.getData('text/plain') ?? '';
      });
    });
    await pageB.keyboard.press('Control+c');
    await expect(pageB.locator('body')).toHaveAttribute('data-copied', 'Second line');

    // Nothing they do changes the text, here or for Ana.
    for (const key of ['x', 'Enter', 'Backspace', 'Delete', 'Control+x', 'Control+v']) {
      await pageB.keyboard.press(key);
    }
    await editorB.evaluate((element) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'pasted');
      const { left, top } = element.getBoundingClientRect();
      const common = { bubbles: true, cancelable: true };
      element.dispatchEvent(new ClipboardEvent('paste', { ...common, clipboardData: data }));
      element.dispatchEvent(
        new DragEvent('drop', {
          ...common,
          dataTransfer: data,
          clientX: left + 5,
          clientY: top + 5,
        }),
      );
    });
    expect(await paragraphs(editorB)).toEqual(['Hello brave new world', 'Second line']);
    await editorA.click();
    await pageA.keyboard.press('Control+End');
    await pageA.keyboard.type('!');
    await expect(editorB.locator('p').last()).toContainText('Second line!');
    await expect(editorA).not.toContainText('pasted');
  });
});

test("an editor sees a viewer's caret, and carets don't get in the viewer's way", async ({
  browser,
}) => {
  await withViewer(browser, async ({ pageA, pageB, editorA, editorB }) => {
    const { ana, ben } = readUsers();
    await tabInto(pageB, editorB);
    await pageB.keyboard.press('Control+Home');
    await expect(
      pageA.locator('.presence-caret').filter({ hasText: ben.displayName }),
    ).toBeVisible();

    // Ana's caret is drawn in Ben's text, exactly where his own is.
    await goToStart(pageA, editorA);
    await expect(
      editorB.locator('p').first().locator('.presence-caret').filter({ hasText: ana.displayName }),
    ).toBeVisible();
    await pageB.keyboard.press('Shift+ArrowRight');
    expect((await selected(pageB)).replace(ana.displayName, '')).toBe('H');
    await pageB.keyboard.press('Control+Home');
    await pageB.keyboard.press('Shift+ArrowRight');
    expect((await selected(pageB)).replace(ana.displayName, '')).toBe('H');
    await pageB.keyboard.press('Control+Home');
    await pageB.keyboard.press('Control+Shift+ArrowRight');
    // What the document has selected, without the name on Ana's caret.
    await expect
      .poll(async () => (await selected(pageB)).replace(ana.displayName, ''))
      .toBe('Hello');
  });
});

test('the keyboard passes a rule, and End stays on its own line', async ({ browser }) => {
  await withViewer(browser, async ({ pageA, pageB, editorA, editorB }) => {
    await editorA.click();
    await pageA.keyboard.press('Control+End');
    await pageA.keyboard.press('Enter');
    await pageA.keyboard.type(`---After ${'and on it goes '.repeat(12)}`);
    await expect(editorB.locator('hr')).toHaveCount(1);
    await expect(editorB.locator('p').last()).toContainText('After');
    // Out of the way: their own caret is the other test's.
    await pageA.getByRole('textbox', { name: 'Title', exact: true }).focus();

    await tabInto(pageB, editorB);
    const last = editorB.locator('p').last();
    const caret = pageB.locator('.read-only-caret');
    await pageB.keyboard.press('Control+End');
    await pageB.keyboard.press('Home');
    const lowest = await topOf(caret);
    // Up to the first line of the last paragraph, then over the rule.
    for (let lines = 0; lines < 10 && (await topOf(caret)) > (await topOf(last)) + 10; lines++) {
      await pageB.keyboard.press('ArrowUp');
    }
    const first = await topOf(caret);
    expect(first).toBeLessThan(lowest);
    await pageB.keyboard.press('End');
    expect(Math.abs((await topOf(caret)) - first)).toBeLessThan(3);
    await pageB.keyboard.press('Home');
    await pageB.keyboard.press('ArrowLeft');
    expect(await topOf(caret)).toBeLessThan(await topOf(editorB.locator('hr')));
    await pageB.keyboard.press('Shift+Home');
    expect(await selected(pageB)).toBe('Second line');

    // Selecting across it, both ways.
    await pageB.keyboard.press('ArrowRight');
    await pageB.keyboard.press('Control+End');
    await pageB.keyboard.press('Control+Shift+Home');
    expect(await selected(pageB)).toContain('Hello brave new world');
    await pageB.keyboard.press('Control+Home');
    for (let lines = 0; lines < 3; lines++) await pageB.keyboard.press('Shift+ArrowDown');
    await pageB.keyboard.press('Shift+End');
    expect(await selected(pageB)).toContain('After');

    // A rule at the very start: there is nothing above to go to, so the caret stays.
    await goToStart(pageA, editorA);
    await pageA.keyboard.type('---');
    await expect(editorB.locator('hr')).toHaveCount(2);
    await pageB.keyboard.press('Control+Home');
    const start = await topOf(caret);
    await pageB.keyboard.press('ArrowUp');
    // ProseMirror reads the browser's selection a moment later.
    await pageB.waitForTimeout(250);
    await expect(caret).toHaveCount(1);
    expect(await topOf(caret)).toBe(start);
  });
});

test('the keyboard passes line breaks, and a caret before one', async ({ browser }) => {
  await withViewer(browser, async ({ pageA, pageB, editorA, editorB }) => {
    await editorA.click();
    await pageA.keyboard.press('Control+End');
    await pageA.keyboard.press('Enter');
    await pageA.keyboard.press('Shift+Enter');
    await pageA.keyboard.type('a');
    await pageA.keyboard.press('Shift+Enter');
    await pageA.keyboard.press('Shift+Enter');
    await pageA.keyboard.type('b');
    await expect(editorB.locator('p').last()).toHaveText(/a.*b/s);
    // Ana's caret goes before the first of the two breaks.
    await pageA.keyboard.press('ArrowLeft');
    await pageA.keyboard.press('ArrowUp');
    await pageA.keyboard.press('ArrowUp');
    await pageA.keyboard.press('End');
    await expect(editorB.locator('p').last().locator('.presence-caret')).toBeVisible();

    const caret = pageB.locator('.read-only-caret');
    const place = async () => JSON.stringify(await caret.boundingBox());
    const walk = async (key: string) => {
      const places = [await place()];
      for (let steps = 0; steps < 60; steps++) {
        await pageB.keyboard.press(key);
        const next = await place();
        if (next === places.at(-1)) break;
        places.push(next);
      }
      return places;
    };
    await tabInto(pageB, editorB);
    for (const [right, left] of [
      ['ArrowRight', 'ArrowLeft'],
      ['Control+ArrowRight', 'Control+ArrowLeft'],
    ] as const) {
      await pageB.keyboard.press('Control+End');
      const bottom = await place();
      await pageB.keyboard.press('Control+Home');
      const top = await place();
      const down = await walk(right);
      expect(down.at(-1)).toBe(bottom);
      // Never the same place twice: it doesn't go round in circles.
      expect(new Set(down).size).toBe(down.length);
      const up = await walk(left);
      expect(up.at(-1)).toBe(top);
      expect(new Set(up).size).toBe(up.length);
    }
  });
});

test("the viewer's own caret follows its text, and goes when they can edit", async ({
  browser,
}) => {
  await withViewer(browser, async ({ pageA, pageB, editorA, editorB, title }) => {
    const caret = pageB.locator('.read-only-caret');
    const lastLine = editorB.locator('p').last();
    await tabInto(pageB, editorB);
    await pageB.keyboard.press('Control+End');
    await expect(caret).toHaveCount(1);
    const before = await topOf(caret);

    await goToStart(pageA, editorA);
    await pageA.keyboard.press('Enter');
    await expect.poll(() => topOf(caret)).toBeGreaterThan(before + 10);

    // Narrow enough that the first line wraps, and back on one line's height with the last.
    await pageB.setViewportSize({ width: 375, height: 700 });
    const apart = async () => {
      const line = await lastLine.boundingBox();
      const own = await caret.boundingBox();
      if (line === null || own === null) return Infinity;
      return Math.abs(line.y + line.height / 2 - (own.y + own.height / 2));
    };
    await expect.poll(apart).toBeLessThan(3);

    await setLocalGrant(ADMIN_DATABASE_URL, {
      documentTitle: title,
      email: readUsers().ben.email,
      role: 'editor',
    });
    await expect(editorB).toHaveAttribute('contenteditable', 'true', { timeout: ONE_SYNC });
    await expect(caret).toHaveCount(0);
    await expect(editorB).toBeFocused();
    await pageB.keyboard.type(' from Ben');
    await expect(editorA).toContainText('Second line from Ben');
  });
});

test("a click past a wrapped line's end puts the reader's caret on that line", async ({
  browser,
}) => {
  await withViewer(browser, async ({ pageA, pageB, editorA, editorB }) => {
    await editorA.click();
    await pageA.keyboard.press('Control+End');
    await pageA.keyboard.press('Enter');
    // One long word, broken where the line ends: no space marks the wrap.
    await pageA.keyboard.type(`Wrapping ${'abcdefghij'.repeat(30)}`);
    const long = editorB.locator('p').last();
    await expect(long).toContainText('Wrapping');
    await pageA.getByRole('textbox', { name: 'Title', exact: true }).focus();

    // The paragraph's first line, as laid out.
    const first = await long.evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const rects = [...range.getClientRects()];
      const top = Math.min(...rects.map(({ top }) => top));
      const line = rects.filter((rect) => Math.abs(rect.top - top) < 2);
      return { top, middle: top + (line[0]?.height ?? 0) / 2 };
    });
    const page = await editorB.boundingBox();
    if (page === null) throw new Error('no page');
    // At the page's right edge: past the line's last letter, which wrapped before it.
    const pastEnd = page.x + page.width - 4;

    await pageB.mouse.click(pastEnd, first.middle);
    const caret = pageB.locator('.read-only-caret');
    await expect(caret).toHaveCount(1);
    await expect.poll(() => topOf(caret)).toBeLessThan(first.top + 3);
    expect(await topOf(caret)).toBeGreaterThan(first.top - 3);
  });
});
