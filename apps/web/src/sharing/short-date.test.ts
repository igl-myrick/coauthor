import { expect, test } from 'vitest';
import { shortDateTime } from './short-date';

test('shortDateTime: with the time, and the year when it is another', () => {
  const at = new Date(2026, 0, 14, 15, 5).toISOString();
  // Newer ICU puts a narrow space before PM.
  const shown = (now: Date) => shortDateTime(at, now, 'en-US').replace(/\s/g, ' ');
  expect(shown(new Date(2026, 5, 1))).toBe('Jan 14, 3:05 PM');
  expect(shown(new Date(2027, 5, 1))).toBe('Jan 14, 2026, 3:05 PM');
});
