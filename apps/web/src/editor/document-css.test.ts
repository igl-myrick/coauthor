import { expect, test } from 'vitest';
import bannerCss from './DocumentBanner.css?raw';
import css from './DocumentScreen.css?raw';
import fullPageCss from './FullPageState.css?raw';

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

test('a long title without spaces wraps in the failure message and the full-page state', () => {
  const failure = /\n\.document-failure\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(failure).toMatch(/overflow-wrap:\s*anywhere/);
  const state = /\.full-page-state\s*\{([^}]*)\}/.exec(fullPageCss)?.[1] ?? '';
  expect(state).toMatch(/overflow-wrap:\s*anywhere/);
});

test('on a phone the failure message keeps off the edges and banner buttons are 44 px tall', () => {
  const failure = /\.document-failure\s*\{([^}]*)\}/.exec(phone)?.[1] ?? '';
  expect(failure).toMatch(/margin:\s*[^;]*20px/);
  const bannerPhone = /@media \(max-width: 767px\)\s*\{([\s\S]*?)\n\}/.exec(bannerCss)?.[1] ?? '';
  expect(bannerPhone).toMatch(/\.document-banner \.btn\s*\{[^}]*min-height:\s*44px/);
});

test("the button under a message keeps its own width, and off a phone's edges", () => {
  const action = /\n\.document-frame-action\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(action).toMatch(/align-self:\s*flex-start/);
  const phoneAction = /\.document-frame-action\s*\{([^}]*)\}/.exec(phone)?.[1] ?? '';
  expect(phoneAction).toMatch(/margin:\s*[^;]*20px/);
});
