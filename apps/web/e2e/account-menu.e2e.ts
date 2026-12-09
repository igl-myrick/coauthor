// The account menu on a short window. Under 520 px tall the collapsed rail scrolls (Rail.css),
// and a menu inside it was cut to the rail's 68 px; it now opens in the top layer. jsdom
// can't see clipping, so this runs in real browsers.
import { expect, test } from '@playwright/test';
import { signIn } from './app';
import { readUsers } from './users';

test('the account menu shows in full on a short window', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 480 });
  await signIn(page, readUsers().ana);
  const rail = page.getByRole('navigation', { name: 'Main' });
  await expect(rail).toHaveAttribute('data-collapsed', 'true');

  await rail.getByRole('button', { name: 'Account', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Account' });
  await expect(menu).toBeVisible();

  // Every corner of the popover is the topmost thing there: nothing clips or covers it.
  const covered = await page.evaluate(() => {
    const popover = document.querySelector('.menu-popover');
    if (popover === null) return ['no popover'];
    const box = popover.getBoundingClientRect();
    const inset = 4;
    const corners = [
      [box.left + inset, box.top + inset],
      [box.right - inset, box.top + inset],
      [box.left + inset, box.bottom - inset],
      [box.right - inset, box.bottom - inset],
    ] as const;
    return corners
      .filter(([x, y]) => !popover.contains(document.elementFromPoint(x, y)))
      .map(([x, y]) => `${Math.round(x)},${Math.round(y)}`);
  });
  expect(covered).toEqual([]);
  const box = await menu.boundingBox();
  // Wider than the 68 px rail, and inside the window.
  expect(box?.width).toBeGreaterThan(150);
  expect(box?.y).toBeGreaterThanOrEqual(0);

  await page.getByRole('menuitemradio', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'coauthor-light');
});
