import { expect, test } from 'vitest';
import screenCss from './DocumentScreen.css?raw';
import css from './Toolbar.css?raw';
import popoverCss from './ToolbarPopover.css?raw';

// Layout that lives in CSS, which jsdom doesn't lay out (design system §4.5).

const phone = /@media \(max-width: 767px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
const bottom = /\.toolbar\[data-variant='bottom'\]\s*\{([^}]*)\}/.exec(phone)?.[1] ?? '';

test('on a phone the toolbar is fixed above the keyboard, one row that scrolls sideways', () => {
  expect(bottom).toMatch(/position:\s*fixed/);
  expect(bottom).toMatch(/bottom:\s*var\(--toolbar-inset\)/);
  expect(bottom).toMatch(/overflow-x:\s*auto/);
  expect(bottom).toMatch(/flex-wrap:\s*nowrap/);
  expect(bottom).toMatch(/padding-bottom:[^;]*env\(safe-area-inset-bottom\)/);
});

test('the bar fits in the page bottom padding, so the last line stays clear', () => {
  expect(bottom).toMatch(/max-height:\s*4rem/);
  const phoneScreen = /@media \(max-width: 767px\)\s*\{([\s\S]*?)\n\}/.exec(screenCss)?.[1] ?? '';
  expect(phoneScreen).toMatch(/\.document-body\s*\{[^}]*padding:\s*0 0 4rem/);
});

test('no hard-coded colors', () => {
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test('a hidden toolbar is not displayed, whatever its display rule', () => {
  expect(css).toMatch(/\.toolbar\[hidden\]\s*\{\s*display:\s*none/);
});

test("on a phone a panel's sheet sits above the keyboard, as the bar does", () => {
  expect(popoverCss).toMatch(
    /\.toolbar-popover\[data-variant='sheet'\]\s*\{[^}]*bottom:\s*var\(--toolbar-inset,\s*0px\)/,
  );
});
