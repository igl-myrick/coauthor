import { expect, test } from 'vitest';
import { limitTitle, MAX_TITLE_LENGTH } from './title';

const FAMILY = '👨‍👩‍👧'; // 5 code points, one character
const codePoints = (s: string) => [...s].length;

test('the limit is the database check (char_length(title) <= 500)', () => {
  expect(MAX_TITLE_LENGTH).toBe(500);
});

test('a title within the limit is unchanged, counted in code points', () => {
  expect(limitTitle('Plan')).toBe('Plan');
  const emoji = '😀'.repeat(300); // 600 UTF-16 units, 300 code points
  expect(limitTitle(emoji)).toBe(emoji);
});

test('cuts to 500 code points', () => {
  expect(limitTitle('x'.repeat(501))).toBe('x'.repeat(500));
});

test('drops an emoji whole', () => {
  expect(limitTitle('x'.repeat(499) + '😀😀')).toBe('x'.repeat(499) + '😀');
});

test('drops a joined emoji whole', () => {
  expect(limitTitle('x'.repeat(497) + FAMILY)).toBe('x'.repeat(497));
  expect(limitTitle(FAMILY.repeat(101))).toBe(FAMILY.repeat(100));
});

test('drops a flag whole', () => {
  expect(limitTitle('x'.repeat(499) + '🇫🇷')).toBe('x'.repeat(499));
});

test('drops a letter with its accent whole', () => {
  expect(limitTitle('x'.repeat(499) + 'e\u0301')).toBe('x'.repeat(499));
});

test('is never over the limit', () => {
  for (const tail of ['😀', FAMILY, '🇫🇷', 'e\u0301', 'ab']) {
    expect(codePoints(limitTitle('x'.repeat(498) + tail.repeat(3)))).toBeLessThanOrEqual(500);
  }
});

test('a first character too long to fit is cut by code point rather than lost', () => {
  // One grapheme: a letter with 600 accents stacked on it.
  const glitch = 'a' + '\u0301'.repeat(600);
  expect(limitTitle(glitch)).toBe('a' + '\u0301'.repeat(499));
  expect(limitTitle('abc' + glitch)).toBe('abc');
});
