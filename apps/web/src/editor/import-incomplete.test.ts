import { expect, test } from 'vitest';
import { importIncompleteText } from './import-incomplete';

test('names only what was left out, in order', () => {
  expect(importIncompleteText(['image'])).toBe("Some content wasn't imported: images.");
  expect(importIncompleteText(['table', 'image'])).toBe(
    "Some content wasn't imported: images, tables.",
  );
  expect(importIncompleteText(['comment', 'checklist', 'table', 'image'])).toBe(
    "Some content wasn't imported: images, tables, checklists, comments.",
  );
});
