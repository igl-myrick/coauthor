import { expect, test } from 'vitest';
import css from './NewDocumentButton.css?raw';

// Layout that lives in CSS, which jsdom doesn't lay out.

test('the icon-only button drops its padding, so the icon fits the collapsed rail', () => {
  // ply's button padding (24 px a side) squeezed the icon to 3 px in the 68 px rail.
  const rule = /\.new-document-wrap\[data-icon-only='true'\] \.new-document\s*\{([^}]*)\}/.exec(
    css,
  );
  expect(rule?.[1]).toMatch(/padding:\s*0/);
});

test('the icon never shrinks', () => {
  const rule = /\.new-document svg\s*\{([^}]*)\}/.exec(css);
  expect(rule?.[1]).toMatch(/flex:\s*none/);
});
