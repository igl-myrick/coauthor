import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import script from '../../public/theme-init.js?raw';
import { createPreferencesStore, PREFERENCES_STORAGE_KEY } from '../preferences-store';
import { installMatchMedia } from '../test/match-media';
import { resolveTheme, THEME_SETTINGS } from './theme';

function runThemeInit(): string | null {
  // The browser runs it as a classic script; run its text the same way.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs our own public/theme-init.js
  const run = new Function(script) as () => void;
  run();
  return document.documentElement.getAttribute('data-theme');
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  localStorage.clear();
});

describe('public/theme-init.js', () => {
  test('defaults to dark with nothing stored', () => {
    installMatchMedia(true);
    expect(runThemeInit()).toBe('coauthor-dark');
  });

  test.each(['{not json', '"light"', '{"state":null}', '{"state":{"theme":"sepia"}}'])(
    'falls back to dark for stored %s',
    (stored) => {
      installMatchMedia(true);
      localStorage.setItem(PREFERENCES_STORAGE_KEY, stored);
      expect(runThemeInit()).toBe('coauthor-dark');
    },
  );

  // Stores each setting through the real preferences store, so a change to the
  // storage key or the stored shape breaks this test.
  for (const setting of THEME_SETTINGS) {
    for (const systemLight of [false, true]) {
      test(`agrees with resolveTheme for ${setting}, system light=${String(systemLight)}`, () => {
        installMatchMedia(systemLight);
        createPreferencesStore().getState().setTheme(setting);
        expect(runThemeInit()).toBe(resolveTheme(setting, systemLight));
      });
    }
  }
});
