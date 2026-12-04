import { expect, it } from 'vitest';
import { normalizeCssColor } from './colors';

/** Asserts every channel is within ±1 of the expected value; rounding may differ by one step. */
function expectHexNear(actual: string | null, expected: string): void {
  expect(actual).toMatch(/^#[0-9a-f]{6}$/);
  const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const got = channels(actual ?? '');
  channels(expected).forEach((want, i) => {
    expect(Math.abs((got[i] ?? NaN) - want), `${actual} vs ${expected}`).toBeLessThanOrEqual(1);
  });
}

it.each([
  ['hsl(0 100% 50%)', '#ff0000'],
  ['hsl(120, 100%, 25%)', '#008000'],
  ['hsl(210deg 50% 40%)', '#336699'],
  ['hsl(0.5turn 100% 50%)', '#00ffff'],
  ['HSLA(240 100% 50% / 0.5)', '#0000ff'],
  ['hwb(120 20% 30%)', '#33b333'],
  ['hwb(0 60% 60%)', '#808080'],
  ['oklab(0.628 0.2249 0.1258)', '#ff0000'],
  ['oklch(62.8% 0.2577 29.23)', '#ff0000'],
  ['oklch(0.7 0.4 150)', '#00d600'], // outside sRGB: clamped
  ['lab(54.29 80.8 69.89)', '#ff0000'],
  ['lch(54.29 106.84 40.85)', '#ff0000'],
  ['lab(100 0 0)', '#ffffff'],
  ['oklch(0.5 none 0)', '#636363'],
])('%s → %s', (input, out) => expectHexNear(normalizeCssColor(input), out));

it.each([
  'hsl(0 100% 50% / 0)',
  'oklch(0.5 0.1)',
  'lab(50 20)',
  'hsl(red 100% 50%)',
  'color(display-p3 1 0 0)',
  'oklch(0.5 0.1 30 / )',
])('drops %s', (input) => expect(normalizeCssColor(input)).toBeNull());
