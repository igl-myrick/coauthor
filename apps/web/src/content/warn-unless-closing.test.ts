import { afterEach, beforeEach, expect, test, vi, type MockInstance } from 'vitest';
import { warnUnlessClosing } from './warn-unless-closing';

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  warn.mockRestore();
});

// As Dexie names a request the browser cancelled.
const cancelled = () => Object.assign(new Error('A request was aborted'), { name: 'AbortError' });

test('a failure is logged at once', () => {
  const error = new Error('full');
  warnUnlessClosing('Saving failed', error);
  expect(warn).toHaveBeenCalledExactlyOnceWith('Saving failed', error);
});

test('a cancelled write is logged only if the page is still there a second later', () => {
  const error = cancelled();
  warnUnlessClosing('Saving failed', error);
  vi.advanceTimersByTime(999);
  expect(warn).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(warn).toHaveBeenCalledExactlyOnceWith('Saving failed', error);
});
