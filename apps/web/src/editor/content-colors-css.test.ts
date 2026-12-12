import { PRESET_COLORS } from '@coauthor/editor';
import { describe, expect, test } from 'vitest';
import { contrast, valueIn } from '../test/css-contrast';
import themeCss from '../theme/theme.css?raw';
import css from './ContentEditor.css?raw';

// Preset colors on the page (formatting toolbar design, "Preset colors on the page").

test.each(PRESET_COLORS)('%s has a text rule and a highlight rule', (name) => {
  expect(css).toMatch(
    new RegExp(String.raw`\[data-text-color='${name}'\]\s*\{\s*color:\s*var\(--co-text-${name}\)`),
  );
  expect(css).toMatch(
    new RegExp(
      String.raw`mark\[data-highlight-color='${name}'\]\s*\{\s*background-color:\s*var\(--co-highlight-${name}\)`,
    ),
  );
});

test('a plain mark renders yellow', () => {
  expect(css).toMatch(
    /mark:not\(\[data-highlight-color\]\)\s*\{[^}]*background-color:\s*var\(--co-highlight-yellow\)/,
  );
});

test('text inside a highlight keeps its own color', () => {
  expect(css).toMatch(/\.content-editor mark\s*\{[^}]*color:\s*inherit/);
});

test('no hard-coded colors', () => {
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});

// Design system §3.8: text at least 4.5:1 on the page; body text at least 4.5:1 on a highlight.
describe.each(["[data-theme='coauthor-dark']", "[data-theme='coauthor-light']"])(
  '%s presets',
  (theme) => {
    const page = valueIn(themeCss, theme, '--co-page-bg');
    const body = valueIn(themeCss, theme, '--co-page-color');
    test.each(PRESET_COLORS)('%s text is at least 4.5:1 on the page', (name) => {
      expect(contrast(valueIn(themeCss, theme, `--co-text-${name}`), page)).toBeGreaterThanOrEqual(
        4.5,
      );
    });
    test.each(PRESET_COLORS)('body text is at least 4.5:1 on %s highlight', (name) => {
      expect(
        contrast(body, valueIn(themeCss, theme, `--co-highlight-${name}`)),
      ).toBeGreaterThanOrEqual(4.5);
    });
  },
);
