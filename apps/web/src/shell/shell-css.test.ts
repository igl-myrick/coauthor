import { expect, test } from 'vitest';
import accountMenuCss from './AccountMenu.css?raw';
import appShellCss from './AppShell.css?raw';
import newDocumentCss from '../documents/NewDocumentButton.css?raw';
import listHeadingCss from '../list/ListHeading.css?raw';
import menuCss from './Menu.css?raw';
import railCss from './Rail.css?raw';
import statusLineCss from './StatusLine.css?raw';
import syncStatusCss from './SyncStatusLine.css?raw';

// Behavior that lives in CSS, which jsdom doesn't lay out.

test('the status line stays in the accessibility tree while empty', () => {
  // display: none would remove the live region, so what appears in it later goes unannounced.
  expect(statusLineCss).not.toMatch(/display:\s*none/);
});

test('the sync icon spins only for those who accept motion', () => {
  const moving = /@media \(prefers-reduced-motion: no-preference\)\s*\{([\s\S]*?)\n\}/.exec(
    syncStatusCss,
  );
  expect(moving?.[1]).toMatch(/animation:/);
  expect(syncStatusCss.replace(moving?.[0] ?? '', '')).not.toMatch(/animation:/);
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

test('the menu popover is placed against the window, not inside the rail', () => {
  // In the top layer (Menu.tsx), from its button's position: the short window's scrolling
  // rail can't clip it. The browser's [popover] centering is undone.
  const rule = /\.menu-popover\[data-variant='popover'\]\s*\{([^}]*)\}/.exec(menuCss);
  expect(rule?.[1]).toMatch(/position:\s*fixed/);
  expect(rule?.[1]).toMatch(/inset:\s*auto/);
  expect(rule?.[1]).toMatch(/margin:\s*0/);
  expect(rule?.[1]).toMatch(/left:\s*var\(--menu-left\)/);
  expect(rule?.[1]).toMatch(/bottom:\s*calc\(var\(--menu-bottom\) \+ var\(--ply-space-xs\)\)/);
  // A window too short for the whole menu scrolls it instead of cutting it off.
  expect(rule?.[1]).toMatch(/max-height:/);
  expect(rule?.[1]).toMatch(/overflow-y:\s*auto/);
});

test("the phone's menu sheet spans the window, undoing the browser's popover centering", () => {
  const rule = /\.menu-popover\[data-variant='sheet'\]\s*\{([^}]*)\}/.exec(menuCss);
  expect(rule?.[1]).toMatch(/inset:\s*auto 0 0/);
  expect(rule?.[1]).toMatch(/margin:\s*0/);
  expect(rule?.[1]).toMatch(/width:\s*auto/);
});

test('every tooltip stays hidden after Escape dismisses it', () => {
  // A tooltip shows by undoing its visually-hidden clip; each such rule must step aside while
  // the shell is marked dismissed (AppShell, WCAG 1.4.13).
  const sheets = { railCss, newDocumentCss, listHeadingCss, syncStatusCss };
  for (const [name, css] of Object.entries(sheets)) {
    // Without the media queries' openers, which would read as the first rule's selector.
    const rules = css.replace(/@media[^{]*\{/g, '');
    const showRules = [...rules.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((rule) =>
      /clip-path:\s*none/.test(rule[2] ?? ''),
    );
    expect(showRules.length, name).toBeGreaterThan(0);
    for (const rule of showRules) {
      const selectors = (rule[1] ?? '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split(',')
        .map((selector) => selector.replace(/\s+/g, ' ').trim());
      for (const selector of selectors) {
        expect(selector, name).toMatch(/^\.app-shell:not\(\[data-tooltips-dismissed\]\) /);
      }
    }
  }
});

test('the sync words show on hover only where there is hover', () => {
  // A touch browser keeps :hover on the last tapped element, so a second press would not close them.
  const hovering = /@media \(hover: hover\)\s*\{([\s\S]*?)\n\}/.exec(syncStatusCss);
  expect(hovering?.[1]).toMatch(/:hover/);
  const rest = syncStatusCss.replace(hovering?.[0] ?? '', '').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(rest).not.toMatch(/:hover/);
  // The keyboard shows them on every device.
  expect(rest).toMatch(/:focus-visible/);
});
