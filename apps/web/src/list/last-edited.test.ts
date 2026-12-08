import { expect, test } from 'vitest';
import { formatLastEdited } from './last-edited';

const now = new Date(2026, 11, 8, 18, 0);
/** A local time, as an ISO timestamp. */
const at = (year: number, month: number, day: number, hour: number, minute: number) =>
  new Date(year, month, day, hour, minute).toISOString();

test('null is Not edited yet', () => {
  expect(formatLastEdited(null, now, 'en-US')).toBe('Not edited yet');
});

test('today shows the time', () => {
  // Newer ICU puts U+202F, not a space, before PM.
  expect(formatLastEdited(at(2026, 11, 8, 15, 41), now, 'en-US')).toMatch(/^3:41\s?PM$/u);
});

test('this year shows the month and day', () => {
  expect(formatLastEdited(at(2026, 11, 4, 9, 0), now, 'en-US')).toBe('Dec 4');
});

test('an older year shows the full date', () => {
  expect(formatLastEdited(at(2025, 11, 4, 9, 0), now, 'en-US')).toBe('Dec 4, 2025');
});

test('a server timestamp with an offset is read correctly', () => {
  const server = formatLastEdited('2026-12-08T15:41:00+00:00', now, 'en-US');
  const client = formatLastEdited('2026-12-08T15:41:00.000Z', now, 'en-US');
  expect(server).toBe(client);
  expect(server).not.toBe('Not edited yet');
});
