import plyCss from 'ply-css/dist/css/ply.css?raw';
import { describe, expect, test } from 'vitest';
import themeCss from './theme.css?raw';

// Custom properties declared in the top-level rule whose whole selector is
// `selector` (so not the shared rule that lists both themes).
function declaredIn(css: string, selector: string): Set<string> {
  const start = css.indexOf(`\n\n${selector} {`);
  if (start === -1) throw new Error(`no rule for ${selector}`);
  const body = css.slice(start, css.indexOf('}', start));
  return new Set(body.match(/--[a-z0-9-]+(?=\s*:)/g) ?? []);
}

// ply variables that are not colors: sizes, fonts and radii are shared by both
// themes (or left at ply's values), not set per theme.
const notColor =
  /^--ply-(radius|space|control|font|border-radius|btn-border-radius|label-radius|badge-radius|input-radius|nav-stacked-radius|btn-font-size|btn-gap)/;

// Every --ply-* variable ply's CSS declares or reads that holds a color.
const plyColorVariables = [...new Set(plyCss.match(/--ply-[a-z0-9-]+/g) ?? [])].filter(
  (name) => !notColor.test(name),
);

// The value a top-level rule whose whole selector is `selector` gives `name`.
function valueIn(css: string, selector: string, name: string): string {
  const start = css.indexOf(`

${selector} {`);
  const body = css.slice(start, css.indexOf('}', start));
  const value = new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1];
  if (value === undefined) throw new Error(`${selector} does not set ${name}`);
  return value.trim();
}

// WCAG 2.1 relative luminance and contrast ratio, for #rrggbb colors.
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const dark = declaredIn(themeCss, "[data-theme='coauthor-dark']");
const light = declaredIn(themeCss, "[data-theme='coauthor-light']");

describe('theme blocks', () => {
  test('ply defines color variables to check against', () => {
    expect(plyColorVariables.length).toBeGreaterThan(100);
  });

  test('the dark block sets every ply color variable', () => {
    expect(plyColorVariables.filter((name) => !dark.has(name))).toEqual([]);
  });

  test('the light block sets every ply color variable', () => {
    expect(plyColorVariables.filter((name) => !light.has(name))).toEqual([]);
  });

  test('both blocks set the same variables', () => {
    expect([...dark].sort()).toEqual([...light].sort());
  });

  test('both blocks set the eight preset colors', () => {
    const presets = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'gray'];
    for (const block of [dark, light]) {
      for (const name of presets) {
        expect(block.has(`--co-text-${name}`)).toBe(true);
        expect(block.has(`--co-highlight-${name}`)).toBe(true);
      }
    }
  });
});

// An input's border is what shows where the field is, so it needs 3:1 against
// everything a field sits on (WCAG 1.4.11; design system spec §3.2).
describe.each(["[data-theme='coauthor-dark']", "[data-theme='coauthor-light']"])(
  '%s input border',
  (selector) => {
    const border = valueIn(themeCss, selector, '--co-border-input');

    test.each(['--ply-bg-surface', '--ply-bg-body', '--ply-bg-muted', '--ply-color-input-bg'])(
      'has at least 3:1 against %s',
      (name) => {
        expect(contrast(border, valueIn(themeCss, selector, name))).toBeGreaterThanOrEqual(3);
      },
    );

    test('is the border ply draws inputs with', () => {
      expect(valueIn(themeCss, selector, '--ply-color-input-border')).toBe(
        'var(--co-border-input)',
      );
    });
  },
);
