import { describe, expect, test } from 'vitest';
import { isThemeSetting, resolveTheme } from './theme';

describe('resolveTheme', () => {
  test.each([
    ['dark', false, 'coauthor-dark'],
    ['dark', true, 'coauthor-dark'],
    ['light', false, 'coauthor-light'],
    ['light', true, 'coauthor-light'],
    ['system', false, 'coauthor-dark'],
    ['system', true, 'coauthor-light'],
  ] as const)('%s with system light=%s is %s', (setting, systemLight, expected) => {
    expect(resolveTheme(setting, systemLight)).toBe(expected);
  });
});

test('isThemeSetting accepts only the three settings', () => {
  expect(['dark', 'light', 'system'].every(isThemeSetting)).toBe(true);
  expect([undefined, null, '', 'Dark', 'coauthor-dark', 1].some(isThemeSetting)).toBe(false);
});
