import { describe, expect, it } from 'vitest';
import { normalizeCssColor, parseStoredColor, toStoredColor } from './colors';

describe('parseStoredColor', () => {
  it('reads presets, known and unknown', () => {
    expect(parseStoredColor('preset:red')).toEqual({ kind: 'preset', name: 'red', known: true });
    expect(parseStoredColor('preset:teal')).toEqual({ kind: 'preset', name: 'teal', known: false });
  });
  it('reads lowercase six-digit hex', () => {
    expect(parseStoredColor('#1a2b3c')).toEqual({ kind: 'custom', hex: '#1a2b3c' });
  });
  it.each([
    'red',
    'preset:',
    'preset:Red',
    'preset:red ',
    '#1A2B3C',
    '#abc',
    '#1a2b3c4d',
    '',
    null,
    42,
  ])('rejects %j', (v) => expect(parseStoredColor(v)).toBeNull());
});

describe('normalizeCssColor', () => {
  it.each([
    ['#ABC', '#aabbcc'],
    ['#A1B2C3', '#a1b2c3'],
    ['#a1b2c380', '#a1b2c3'],
    ['  red ', '#ff0000'],
    ['RebeccaPurple', '#663399'],
    ['rgb(255, 0, 0)', '#ff0000'],
    ['rgba(0,128,0,0.5)', '#008000'],
    ['rgb(255 0 0 / 50%)', '#ff0000'],
    ['rgb(100%, 0%, 0%)', '#ff0000'],
    ['rgb(300, -5, 0)', '#ff0000'],
  ])('%s → %s', (input, out) => expect(normalizeCssColor(input)).toBe(out));

  it.each([
    'transparent',
    'inherit',
    'initial',
    'unset',
    'currentcolor',
    'var(--x)',
    'color(display-p3 1 0 0)',
    'rgba(0,0,0,0)',
    '#a1b2c300',
    '#12',
    'notacolor',
    '',
  ])('drops %s', (input) => expect(normalizeCssColor(input)).toBeNull());
});

describe('toStoredColor', () => {
  it('accepts stored forms only', () => {
    expect(toStoredColor('preset:blue')).toBe('preset:blue');
    expect(toStoredColor('#00ff00')).toBe('#00ff00');
    expect(toStoredColor('blue')).toBeNull();
    expect(toStoredColor('#00FF00')).toBeNull();
  });
});

describe('normalizeCssColor never returns anything but #rrggbb or null', () => {
  it.each([
    'hsl(1e999 100% 50%)',
    'lab(50 1e999 0)',
    'oklch(0.5 1e999 1e999)',
    'rgb(1e999 0 0)',
    'constructor',
    '__proto__',
    'tostring',
    'hasownproperty',
  ])('%s', (input) => {
    const result = normalizeCssColor(input);
    expect(result === null || /^#[0-9a-f]{6}$/.test(result)).toBe(true);
  });
});
