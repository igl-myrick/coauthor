import { expect, test } from 'vitest';
import accountMenuCss from './AccountMenu.css?raw';
import appShellCss from './AppShell.css?raw';
import railCss from './Rail.css?raw';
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

test('the rail paints above the main area', () => {
  // Rows in <main> are positioned; without this they paint over the rail's tooltips and menu.
  const rule = /\.app-shell > \.rail\s*\{([^}]*)\}/.exec(appShellCss);
  expect(rule?.[1]).toMatch(/z-index:\s*20/);
});

test('a short window lets the collapsed rail scroll', () => {
  const block = /@media \(max-height: 519px\)\s*\{([\s\S]*?)\n\}/.exec(railCss);
  expect(block?.[1]).toMatch(/\.rail\[data-collapsed='true'\]\s*\{[^}]*overflow-y:\s*auto/);
});
