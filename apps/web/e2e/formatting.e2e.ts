// The formatting toolbar in a real browser (task 4.2): formatting reaches the stored content
// and survives a reload, preset colors render in the theme's value, and on a phone the bar
// sits at the bottom while editing. jsdom can't lay out either.
import { expect, test, type Locator } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

test('formatting from the toolbar survives a reload', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Formatting check');
  // Connected, so each edit also goes to the server at once. Before that, a new document's edits
  // are only on the device, where one made while a pull is being stored waits its turn to be
  // saved: a reload in that moment loses it, as a browser can't hold a reload for a save.
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  const editor = editorOf(page, 'Formatting check');
  await editor.click();
  await page.keyboard.type('Hello world');
  await page.keyboard.press('Shift+Control+ArrowLeft');

  const toolbar = page.getByRole('toolbar', { name: 'Formatting' });
  await toolbar.getByRole('button', { name: 'Bold' }).click();
  await toolbar.getByRole('button', { name: 'Text color' }).click();
  await page.getByRole('radio', { name: 'Red' }).click();

  const red = editor.locator('strong [data-text-color="red"], [data-text-color="red"] strong');
  await expect(red).toHaveText('world');

  await page.reload();
  const reloaded = editorOf(page, 'Formatting check').locator(
    'strong [data-text-color="red"], [data-text-color="red"] strong',
  );
  await expect(reloaded).toHaveText('world');

  // The preset renders in the theme's value, not as no color.
  const [shown, expected] = await reloaded.evaluate((element) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--co-text-red)';
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(element).color, want];
  });
  expect(shown).toBe(expected);
});

test('on a phone the toolbar sits at the bottom while editing', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Phone formatting');
  await page.setViewportSize({ width: 375, height: 740 });

  const toolbar = page.getByRole('toolbar', { name: 'Formatting' });
  await expect(toolbar).toBeHidden();
  await editorOf(page, 'Phone formatting').click();
  await expect(toolbar).toBeVisible();
  const box = await toolbar.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.abs((box?.y ?? 0) + (box?.height ?? 0) - 740)).toBeLessThanOrEqual(1);

  // Tapping a button keeps the bar: the tap lands.
  await toolbar.getByRole('button', { name: 'Bold' }).click();
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Bold' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test("a tap outside a phone panel's sheet only closes it", async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Phone panels');
  await page.setViewportSize({ width: 375, height: 740 });
  const editor = editorOf(page, 'Phone panels');
  await editor.click();
  await page.keyboard.type('Hello world');
  await page.keyboard.press('Shift+Control+ArrowLeft');
  const toolbar = page.getByRole('toolbar', { name: 'Formatting' });

  // Over a button in the top bar, then over the text, which would lose its selection.
  const targets = [
    page.getByRole('button', { name: 'Open navigation' }),
    editor.getByText('Hello'),
  ];
  for (const name of ['Text color', 'Highlight', 'Link']) {
    for (const target of targets) {
      const box = await target.boundingBox();
      if (box === null) throw new Error('not on screen');
      await toolbar.getByRole('button', { name }).click();
      const panel = page.getByRole('dialog', { name });
      await expect(panel).toBeVisible();
      // Focus moves into the panel, and the sheet spans the window's bottom edge.
      await expect(panel.locator(':focus')).toHaveCount(1);
      const sheet = await panel.boundingBox();
      expect([sheet?.x, sheet?.width]).toEqual([0, 375]);
      expect((sheet?.y ?? 0) + (sheet?.height ?? 0)).toBeCloseTo(740, 0);

      await page.mouse.click(box.x + 10, box.y + box.height / 2);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Close navigation' })).toHaveCount(0);
      await expect(toolbar).toBeVisible();
      await expect(name === 'Link' ? editor : toolbar.getByRole('button', { name })).toBeFocused();
      expect(await page.evaluate(() => getSelection()?.toString())).toBe('world');
    }
  }

  // Formatting still applies to the selected word.
  await toolbar.getByRole('button', { name: 'Bold' }).click();
  await expect(editor.locator('strong')).toHaveText('world');
});

test('a custom color waits for Apply, and panel buttons are rounded on every corner', async ({
  page,
}) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Custom color');
  const editor = editorOf(page, 'Custom color');
  await editor.click();
  await page.keyboard.type('words');
  await page.keyboard.press('ControlOrMeta+a');
  const toolbar = page.getByRole('toolbar', { name: 'Formatting' });
  const colored = editor.locator('span[style*="color"]');
  const expectRounded = async (button: Locator) => {
    const corners = await button.evaluate((element) => {
      const style = getComputedStyle(element);
      return [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ];
    });
    expect(new Set(corners).size).toBe(1);
    expect(corners[0]).not.toBe('0px');
  };

  await toolbar.getByRole('button', { name: 'Text color' }).click();
  const panel = page.getByRole('dialog', { name: 'Text color' });
  await panel.getByLabel('Custom color').fill('#3366cc');
  await expect(panel.getByRole('button', { name: 'Apply' })).toBeFocused();
  for (const name of ['None', 'Cancel', 'Apply']) {
    await expectRounded(panel.getByRole('button', { name }));
  }
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel).toHaveCount(0);
  await expect(colored).toHaveCount(0);

  await toolbar.getByRole('button', { name: 'Text color' }).click();
  await panel.getByLabel('Custom color').fill('#3366cc');
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect(colored).toHaveText('words');

  await toolbar.getByRole('button', { name: 'Link' }).click();
  await expectRounded(
    page.getByRole('dialog', { name: 'Link' }).getByRole('button', { name: 'Apply' }),
  );
});

test('a list takes the lines selected, not one the selection only touches', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Selected lines');
  const editor = editorOf(page, 'Selected lines');
  await editor.click();
  for (const [index, line] of ['one', 'two', 'three', 'four'].entries()) {
    if (index > 0) await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
  // Down from the start of "two" to the start of "four".
  await editor.getByText('two').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  const list = page
    .getByRole('toolbar', { name: 'Formatting' })
    .getByRole('button', { name: 'Bulleted list' });
  await list.click();
  await expect(editor.getByRole('listitem')).toHaveText(['two', 'three']);
  await expect(list).toHaveAttribute('aria-pressed', 'true');

  // By shortcut, up from the end of "three" to the end of "one".
  await list.click();
  await expect(editor.getByRole('listitem')).toHaveCount(0);
  await editor.getByText('three').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('ControlOrMeta+Shift+8');
  await expect(editor.getByRole('listitem')).toHaveText(['two', 'three']);
});

test('turning a phone upright keeps an open panel over its backdrop', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Turned panel');
  await page.setViewportSize({ width: 844, height: 390 });
  await editorOf(page, 'Turned panel').click();
  const toolbar = page.getByRole('toolbar', { name: 'Formatting' });
  await toolbar.getByRole('button', { name: 'Link' }).click();
  const panel = page.getByRole('dialog', { name: 'Link' });
  const field = panel.getByRole('textbox', { name: 'Link address' });
  await expect(field).toBeFocused();
  await field.fill('example');

  await page.setViewportSize({ width: 390, height: 740 });
  await field.click();
  await expect(field).toHaveValue('example');
  await page.mouse.click(200, 200);
  await expect(panel).toHaveCount(0);
});

test('turning a phone upright keeps an open menu over its backdrop', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Turned menu');
  await page.setViewportSize({ width: 844, height: 390 });
  const editor = editorOf(page, 'Turned menu');
  await editor.click();
  await page.keyboard.type('Quoted');
  const toolbar = page.getByRole('toolbar', { name: 'Formatting' });
  await toolbar.getByRole('button', { name: 'More' }).click();
  const menu = page.getByRole('menu', { name: 'More' });
  const item = (name: string) => menu.getByRole('menuitemcheckbox', { name });
  await page.keyboard.press('ArrowDown');
  await expect(item('Inline code')).toBeFocused();

  await page.setViewportSize({ width: 390, height: 740 });
  await expect(page.locator('.menu-popover')).toHaveAttribute('data-variant', 'sheet');
  await expect(item('Inline code')).toBeFocused();
  // Fails if the backdrop would take the click.
  await item('Blockquote').click({ timeout: 5000 });
  await expect(menu).toHaveCount(0);
  await expect(editor.locator('blockquote')).toHaveText('Quoted');
});

test('on a tablet the More menu and the link panel fit inside the window', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Tablet formatting');
  await page.setViewportSize({ width: 768, height: 1024 });
  await editorOf(page, 'Tablet formatting').click();
  const toolbar = page.getByRole('toolbar', { name: 'Formatting' });

  await toolbar.getByRole('button', { name: 'More' }).click();
  const more = await page.getByRole('menu', { name: 'More' }).boundingBox();
  expect((more?.x ?? 0) + (more?.width ?? Infinity)).toBeLessThanOrEqual(768);
  await page.keyboard.press('Escape');

  await toolbar.getByRole('button', { name: 'Link' }).click();
  const panel = page.getByRole('dialog', { name: 'Link' });
  const box = await panel.boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(768);
  await expect(panel.getByRole('button', { name: 'Apply' })).toBeInViewport({ ratio: 1 });
});
