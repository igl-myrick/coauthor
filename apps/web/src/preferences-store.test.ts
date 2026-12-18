import { beforeEach, expect, test } from 'vitest';
import { createPreferencesStore, PREFERENCES_STORAGE_KEY } from './preferences-store';

beforeEach(() => {
  localStorage.clear();
});

function stored(): unknown {
  const raw = localStorage.getItem(PREFERENCES_STORAGE_KEY);
  if (raw === null) throw new Error('nothing stored');
  return (JSON.parse(raw) as { state: unknown }).state;
}

test('railCollapsed starts as null', () => {
  expect(createPreferencesStore().getState().railCollapsed).toBeNull();
});

test('setRailCollapsed persists with the theme', () => {
  createPreferencesStore().getState().setRailCollapsed(true);
  expect(stored()).toEqual({ theme: 'dark', railCollapsed: true, showAllThreads: false });
});

test('keeps the theme and drops a corrupt railCollapsed', () => {
  for (const corrupt of ['"yes"', '1', '{}']) {
    localStorage.setItem(
      PREFERENCES_STORAGE_KEY,
      `{"state":{"theme":"light","railCollapsed":${corrupt}},"version":0}`,
    );
    const state = createPreferencesStore().getState();
    expect(state.theme).toBe('light');
    expect(state.railCollapsed).toBeNull();
  }
});

test('reads preferences stored before railCollapsed existed', () => {
  localStorage.setItem(PREFERENCES_STORAGE_KEY, '{"state":{"theme":"system"},"version":0}');
  const state = createPreferencesStore().getState();
  expect(state.theme).toBe('system');
  expect(state.railCollapsed).toBeNull();
});

test('keeps a stored choice to expand the rail', () => {
  localStorage.setItem(
    PREFERENCES_STORAGE_KEY,
    '{"state":{"theme":"dark","railCollapsed":false},"version":0}',
  );
  expect(createPreferencesStore().getState().railCollapsed).toBe(false);
});

test('Show all threads is off until chosen, and remembered', () => {
  const store = createPreferencesStore();
  expect(store.getState().showAllThreads).toBe(false);
  store.getState().setShowAllThreads(true);
  expect(stored()).toMatchObject({ showAllThreads: true });
  expect(createPreferencesStore().getState().showAllThreads).toBe(true);
});

test.each(['"yes"', '1', 'null', '{}'])('a stored Show all threads of %s is ignored', (value) => {
  localStorage.setItem(
    PREFERENCES_STORAGE_KEY,
    `{"state":{"theme":"light","showAllThreads":${value}},"version":0}`,
  );
  const state = createPreferencesStore().getState();
  expect(state.showAllThreads).toBe(false);
  expect(state.theme).toBe('light');
});
