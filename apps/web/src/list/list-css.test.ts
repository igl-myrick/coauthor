import { expect, test } from 'vitest';
import headingCss from './ListHeading.css?raw';

// Layout that lives in CSS, which jsdom doesn't lay out.

test('the search icon paints above the field', () => {
  // ply positions inputs with z-index 2, which hid the icon behind the field.
  const rule = /\.list-heading-search-icon\s*\{([^}]*)\}/.exec(headingCss);
  expect(rule?.[1]).toMatch(/z-index:\s*3/);
});
