import { PRESET_COLORS } from '@coauthor/editor';
import { describe, expect, test } from 'vitest';
import { contrast, valueIn } from '../test/css-contrast';
import themeCss from '../theme/theme.css?raw';
import presenceCss from './PresenceCursors.css?raw';

const THEMES = ["[data-theme='coauthor-dark']", "[data-theme='coauthor-light']"];

/** The declarations of the rule whose selector list includes `selector`. */
function ruleFor(selector: string): string {
  const at = presenceCss.indexOf(selector);
  if (at === -1) throw new Error(`no rule for ${selector}`);
  return presenceCss.slice(presenceCss.indexOf('{', at), presenceCss.indexOf('}', at));
}

test('label text is the page color, never a hard-coded one', () => {
  expect(ruleFor('.presence-label')).toMatch(/color:\s*var\(--co-page-color\)/);
  expect(presenceCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
});

describe.each(PRESET_COLORS)('the %s preset', (preset) => {
  const rule = ruleFor(`.presence-caret[data-color='${preset}']`);

  test('draws its caret line in the preset text color and its label on the preset highlight', () => {
    expect(rule).toContain(`--presence-line: var(--co-text-${preset})`);
    expect(rule).toContain(`--presence-label: var(--co-highlight-${preset})`);
    expect(ruleFor(`.presence-selection[data-color='${preset}']`)).toContain(
      `--presence-label: var(--co-highlight-${preset})`,
    );
  });

  test.each(THEMES)('has a label that reads at 4.5:1 in %s', (theme) => {
    const background = valueIn(themeCss, theme, `--co-highlight-${preset}`);
    const text = valueIn(themeCss, theme, '--co-page-color');
    expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5);
  });

  test.each(THEMES)('has a caret line that shows at 3:1 on the page in %s', (theme) => {
    const line = valueIn(themeCss, theme, `--co-text-${preset}`);
    const page = valueIn(themeCss, theme, '--co-page-bg');
    expect(contrast(line, page)).toBeGreaterThanOrEqual(3);
  });
});
