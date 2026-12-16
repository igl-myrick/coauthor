import { expect, test } from 'vitest';
import css from './DocumentList.css?raw';

// Layout that lives in CSS, which jsdom doesn't lay out.

test('a long title without spaces wraps in the failure message', () => {
  const failure = /\.document-list-failure\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(failure).toMatch(/overflow-wrap:\s*anywhere/);
});
