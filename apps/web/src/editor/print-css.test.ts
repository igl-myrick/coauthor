import { expect, test } from 'vitest';
import css from './print.css?raw';

// Printing a document (import/export design, "Print"): the page and its title only, in the light
// theme's colors (`usePrintInLight` switches the theme while printing).

const print = /@media print\s*\{([\s\S]*)\}\s*$/.exec(css)?.[1] ?? '';

function hidden(selector: string): boolean {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[\\s,])${escaped}(?=[\\s,{])[^{]*\\{[^}]*display:\\s*none`).test(print);
}

test.each([
  '.rail',
  '.app-top-bar',
  '.app-drawer',
  '.document-header > :not(.title-field)',
  '.toolbar',
  '.document-banner',
  '.comments-margin',
  '.comments-panel',
  '.comments-sheet',
  '.thread-card',
  '.lost-notice-region',
  '.presence-caret',
  '.presence-label',
  '.presence-selection',
  '.read-only-caret',
])('%s is not printed', (selector) => {
  expect(hidden(selector)).toBe(true);
});

test('comment highlights are not printed', () => {
  expect(print).toMatch(/\.comment-highlight[^{]*\{[^}]*background(-color)?:\s*none/);
  expect(print).toMatch(/\.comment-highlight[^{]*\{[^}]*text-decoration-line:\s*none/);
});

test('the page prints as plain paper', () => {
  const page = /\.document-page\s*\{([^}]*)\}/.exec(print)?.[1] ?? '';
  expect(page).toMatch(/box-shadow:\s*none/);
  expect(page).toMatch(/border:\s*none/);
});

test('no hard-coded colors', () => {
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
});
