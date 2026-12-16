import { expect, test } from 'vitest';
import headingCss from './ListHeading.css?raw';
import itemRowCss from './ItemRow.css?raw';

// Layout that lives in CSS, which jsdom doesn't lay out.

test('the search icon paints above the field', () => {
  // ply positions inputs with z-index 2, which hid the icon behind the field.
  const rule = /\.list-heading-search-icon\s*\{([^}]*)\}/.exec(headingCss);
  expect(rule?.[1]).toMatch(/z-index:\s*3/);
});

test('a row menu opens toward the row, not past the window edge', () => {
  // The "⋯" sits in the row's last column; Menu's popover starts at its button's left edge.
  const rule = /\.item-row-menu \.menu-popover\[data-variant='popover'\]\s*\{([^}]*)\}/.exec(
    itemRowCss,
  );
  expect(rule?.[1]).toMatch(/right:\s*0/);
  expect(rule?.[1]).toMatch(/left:\s*auto/);
});

test("a row's focus ring follows the focus color, so high contrast changes it too", () => {
  const rule = /\.item-row-link:focus-visible::after\s*\{([^}]*)\}/.exec(itemRowCss);
  expect(rule?.[1]).toMatch(/outline:\s*2px solid var\(--ply-color-focus\)/);
});

test("a row's badge sits above the link that covers the row", () => {
  const rule = /\n\.item-row-badge\s*\{([^}]*)\}/.exec(itemRowCss);
  expect(rule?.[1]).toMatch(/position:\s*relative/);
  expect(rule?.[1]).toMatch(/z-index:\s*1/);
});
