import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { PreferencesStoreProvider } from '../PreferencesStoreProvider';
import { PREFERENCES_STORAGE_KEY, usePreferences } from '../preferences-store';
import { installMatchMedia } from '../test/match-media';
import { THEME_SETTINGS, type ThemeSetting } from './theme';
import { ThemeController } from './ThemeController';

// Stands in for the Theme setting's UI (built in task 2.1).
function ThemeButtons() {
  const setTheme = usePreferences((state) => state.setTheme);
  return THEME_SETTINGS.map((setting) => (
    <button
      key={setting}
      type="button"
      onClick={() => {
        setTheme(setting);
      }}
    >
      {setting}
    </button>
  ));
}

function renderController() {
  render(
    <PreferencesStoreProvider>
      <ThemeController />
      <ThemeButtons />
    </PreferencesStoreProvider>,
  );
}

function choose(setting: ThemeSetting) {
  fireEvent.click(screen.getByRole('button', { name: setting }));
}

const theme = () => document.documentElement.dataset.theme;

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

test('applies dark by default, even when the system prefers light', () => {
  installMatchMedia(true);
  renderController();
  expect(theme()).toBe('coauthor-dark');
});

test('applies the setting when it changes', () => {
  installMatchMedia(false);
  renderController();
  choose('light');
  expect(theme()).toBe('coauthor-light');
  choose('dark');
  expect(theme()).toBe('coauthor-dark');
});

test('Match system follows the system scheme live, and stops when left', () => {
  const system = installMatchMedia(false);
  renderController();
  choose('system');
  expect(theme()).toBe('coauthor-dark');

  act(() => {
    system.setLight(true);
  });
  expect(theme()).toBe('coauthor-light');

  choose('dark');
  expect(theme()).toBe('coauthor-dark');
  expect(system.listenerCount()).toBe(0);
});

test('reads the stored setting on start', () => {
  installMatchMedia(false);
  localStorage.setItem(
    PREFERENCES_STORAGE_KEY,
    JSON.stringify({ state: { theme: 'light' }, version: 0 }),
  );
  renderController();
  expect(theme()).toBe('coauthor-light');
});

test('ignores an unknown stored setting', () => {
  installMatchMedia(true);
  localStorage.setItem(
    PREFERENCES_STORAGE_KEY,
    JSON.stringify({ state: { theme: 'sepia' }, version: 0 }),
  );
  renderController();
  expect(theme()).toBe('coauthor-dark');
});
