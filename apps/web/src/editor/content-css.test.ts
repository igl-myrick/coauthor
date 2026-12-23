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

test("the reader's caret lies over the page, takes no clicks, and blinks only where motion is welcome", () => {
  expect(/\n?\.content-editor\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/position:\s*relative/);
  const caret = /\n\.read-only-caret\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(caret).toMatch(/position:\s*absolute/);
  expect(caret).toMatch(/pointer-events:\s*none/);
  expect(caret).toMatch(/var\(--co-page-color\)/);
  expect(caret).not.toMatch(/animation/);
  const motion = /@media \(prefers-reduced-motion: no-preference\)\s*\{([\s\S]*?)\n\}/.exec(
    css,
  )?.[1];
  expect(motion).toMatch(/\.read-only-caret\s*\{[^}]*animation/);
});

test('list indentation follows each item', () => {
  const lists = /\n\.content-editor ul,\n\.content-editor ol\s*\{([^}]*)\}/.exec(css)?.[1];
  expect(lists).toMatch(/padding-inline-start:\s*0/);
  const items = /\n\.content-editor :is\(ul, ol\) > li\s*\{([^}]*)\}/.exec(css)?.[1];
  expect(items).toMatch(/margin-inline-start:\s*1\.5em/);
  const tasks = /\n\.content-editor ul\[data-type='taskList'\] > li\s*\{([^}]*)\}/.exec(css)?.[1];
  expect(tasks).toMatch(/margin-inline-start:\s*0/);
});

test('underlined text is underlined under letters that hang below the line too', () => {
  // Broken there, as browsers do by default, a row of "g"s has no underline at all.
  const rule = /\n\.content-editor u\s*\{([^}]*)\}/.exec(css)?.[1];
  expect(rule).toMatch(/text-decoration-skip-ink:\s*none/);
});
