import { expect, test } from 'vitest';
import accountMenuCss from './AccountMenu.css?raw';
import statusLineCss from './StatusLine.css?raw';

// Behavior that lives in CSS, which jsdom doesn't lay out.

test('the status line stays in the accessibility tree while empty', () => {
  // display: none would remove the live region, so what appears in it later goes unannounced.
  expect(statusLineCss).not.toMatch(/display:\s*none/);
});

test('a refused sign-out in the collapsed rail shows beside the rail, not inside 68 px', () => {
  const rule = /\.rail\[data-collapsed='true'\] \.account-menu-alert\s*\{([^}]*)\}/.exec(
    accountMenuCss,
  );
  expect(rule?.[1]).toMatch(/position:\s*absolute/);
  expect(rule?.[1]).toMatch(/inset-inline-start:\s*calc\(100% \+/);
  expect(rule?.[1]).toMatch(/width:\s*16rem/);
});
