import { expect, test } from 'vitest';
import { timeAgo } from './time-ago';

const now = new Date('2026-12-17T12:00:00Z');

test.each([
  ['2026-12-17T11:59:40Z', 'now'],
  ['2026-12-17T11:55:00Z', '5m'],
  ['2026-12-17T10:00:00Z', '2h'],
  ['2026-12-14T12:00:00Z', '3d'],
])('%s is %s', (at, words) => {
  expect(timeAgo(at, now)).toBe(words);
});

test('a week or more ago is a date', () => {
  expect(timeAgo('2026-12-01T12:00:00Z', now)).toMatch(/Dec\s+1/);
});

test('a time ahead of this device clock is now', () => {
  expect(timeAgo('2026-12-17T12:30:00Z', now)).toBe('now');
});
