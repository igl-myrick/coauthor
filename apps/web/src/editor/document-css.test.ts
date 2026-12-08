import { expect, test } from 'vitest';
import css from './DocumentScreen.css?raw';

// Layout that lives in CSS, which jsdom doesn't lay out (design system §3.3, §4.5).

const phone = /@media \(max-width: 767px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';

test('the page is 680 px of paper with theme colors and near-square corners', () => {
  expect(css).toMatch(/max-width:\s*calc\(680px \+ 2rem\)/);
  const page = /\n\.document-page\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(page).toMatch(/background:\s*var\(--co-page-bg\)/);
  expect(page).toMatch(/color:\s*var\(--co-page-color\)/);
  expect(page).toMatch(/border-radius:\s*4px/);
});

test('on a phone the page fills the width with 20 px padding and no border', () => {
  const page = /\.document-page\s*\{([^}]*)\}/.exec(phone)?.[1] ?? '';
  expect(page).toMatch(/border:\s*none/);
  expect(page).toMatch(/padding:\s*20px/);
  expect(page).toMatch(/box-shadow:\s*none/);
});

test('no hard-coded colors', () => {
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test("the screen cancels the shell's main padding, so header and page reach the edges", () => {
  const screen = /\n\.document-screen\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(screen).toMatch(/margin:\s*calc\(-1 \* var\(--ply-space-lg\)\)/);
  const phoneScreen = /\.document-screen\s*\{([^}]*)\}/.exec(phone)?.[1] ?? '';
  expect(phoneScreen).toMatch(/margin:\s*calc\(-1 \* var\(--ply-space-md\)\)/);
});
