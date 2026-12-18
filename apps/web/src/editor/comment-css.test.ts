import { describe, expect, test } from 'vitest';
import { contrast, valueIn } from '../test/css-contrast';
import themeCss from '../theme/theme.css?raw';
import css from './ContentEditor.css?raw';

// Comment highlights (comments design, 4.10c): a theme color and an underline, so they don't rely
// on color alone, and stay apart from the text highlight format.

const rule = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`no rule for ${selector}`);
  return css.slice(start, css.indexOf('}', start));
};

test('a highlight has a background and an underline from the theme', () => {
  const body = rule('.content-editor .comment-highlight');
  expect(body).toMatch(/background-color:\s*var\(--co-comment-highlight\)/);
  expect(body).toMatch(/text-decoration-line:\s*underline/);
  expect(body).toMatch(/text-decoration-color:\s*var\(--co-comment-underline\)/);
});

test('the selected highlight has its own background', () => {
  expect(rule('.content-editor .comment-highlight-selected')).toMatch(
    /background-color:\s*var\(--co-comment-highlight-selected\)/,
  );
});

describe.each(["[data-theme='coauthor-dark']", "[data-theme='coauthor-light']"])('%s', (theme) => {
  const page = valueIn(themeCss, theme, '--co-page-bg');
  const text = valueIn(themeCss, theme, '--co-page-color');
  const underline = valueIn(themeCss, theme, '--co-comment-underline');
  test.each(['--co-comment-highlight', '--co-comment-highlight-selected'])(
    'body text is at least 4.5:1 on %s, and its underline at least 3:1',
    (name) => {
      const background = valueIn(themeCss, theme, name);
      expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(underline, background)).toBeGreaterThanOrEqual(3);
    },
  );
  test('the underline is at least 3:1 on the page', () => {
    expect(contrast(underline, page)).toBeGreaterThanOrEqual(3);
  });
  test('the highlight is none of the text highlight colors', () => {
    const presets = [...themeCss.matchAll(/--co-highlight-[a-z]+:\s*(#[0-9a-f]{6})/g)].map(
      (match) => match[1],
    );
    expect(presets).not.toContain(valueIn(themeCss, theme, '--co-comment-highlight'));
  });
});
