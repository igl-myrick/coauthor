// The formatting toolbar in a real browser (task 4.2): formatting reaches the stored content
// and survives a reload, preset colors render in the theme's value, and on a phone the bar
// sits at the bottom while editing. jsdom can't lay out either.
import { expect, test } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

test('formatting from the toolbar survives a reload', async ({ page }) => {
  await signIn(page, readUsers().ana);
  await createDocument(page, 'Formatting check');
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
