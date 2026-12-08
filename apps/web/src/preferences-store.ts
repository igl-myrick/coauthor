import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { DEFAULT_THEME_SETTING, isThemeSetting, type ThemeSetting } from './theme/theme';

// This device's UI preferences, persisted in localStorage. public/theme-init.js
// reads the theme from this key before the app renders, so the key and the
// stored shape ({ state: { theme }, version }) must not change without it.
export const PREFERENCES_STORAGE_KEY = 'coauthor:preferences';

export interface PreferencesState {
  theme: ThemeSetting;
  setTheme: (theme: ThemeSetting) => void;
}

export type PreferencesStore = StoreApi<PreferencesState>;

export function createPreferencesStore(): PreferencesStore {
  return createStore<PreferencesState>()(
    persist(
      (set) => ({
        theme: DEFAULT_THEME_SETTING,
        setTheme: (theme) => {
          set({ theme });
        },
      }),
      {
        name: PREFERENCES_STORAGE_KEY,
        storage: createJSONStorage(() => localStorage),
        partialize: (state) => ({ theme: state.theme }),
        // Stored data is untrusted: keep only a known theme value.
        merge: (persisted, current) => {
          const theme: unknown =
            typeof persisted === 'object' && persisted !== null && 'theme' in persisted
              ? persisted.theme
              : undefined;
          return { ...current, theme: isThemeSetting(theme) ? theme : current.theme };
        },
      },
    ),
  );
}

export const PreferencesStoreContext = createContext<PreferencesStore | null>(null);

function usePreferencesStoreApi(): PreferencesStore {
  const store = useContext(PreferencesStoreContext);
  if (store === null) {
    throw new Error('usePreferences must be used inside PreferencesStoreProvider');
  }
  return store;
}

export function usePreferences<T>(selector: (state: PreferencesState) => T): T {
  return useStore(usePreferencesStoreApi(), selector);
}
