import { expect, test } from 'vitest';
import css from './ContentEditor.css?raw';

// Right-to-left content (Arabic, Hebrew): each block takes its direction from its own text,
// and spacing follows that direction rather than the screen's left edge.

test('each block takes its direction from its own text', () => {
  const rule = /\.content-editor \.ProseMirror :is\([^)]*\)\s*\{([^}]*)\}/.exec(css);
  expect(rule?.[0]).toMatch(/\bp\b/);
  expect(rule?.[0]).toMatch(/\bli\b/);
  expect(rule?.[0]).toMatch(/\bh1\b/);
  expect(rule?.[1]).toMatch(/unicode-bidi:\s*plaintext/);
  expect(rule?.[1]).toMatch(/text-align:\s*start/);
});

test('no spacing is tied to the left or right edge', () => {
  expect(css).not.toMatch(/(padding|margin|border)-(left|right)\b/);
  expect(css).toMatch(/padding-inline-start/);
  expect(css).toMatch(/border-inline-start/);
});
