import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { DEFAULT_THEME_SETTING, isThemeSetting, type ThemeSetting } from './theme/theme';

// This device's UI preferences, persisted in localStorage as
// { state: { theme, railCollapsed, showAllThreads }, version }. public/theme-init.js reads only
// state.theme from this key before the app renders, so the key and that field
// must not change without it.
export const PREFERENCES_STORAGE_KEY = 'coauthor:preferences';

export interface PreferencesState {
  theme: ThemeSetting;
  setTheme: (theme: ThemeSetting) => void;
  /** The user's choice to collapse the rail; `null` until they make one, so the layout decides. */
  railCollapsed: boolean | null;
  setRailCollapsed: (collapsed: boolean) => void;
  /** Every thread beside the page, rather than one at a time (4.10f). Off by default. */
  showAllThreads: boolean;
  setShowAllThreads: (show: boolean) => void;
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
        railCollapsed: null,
        setRailCollapsed: (railCollapsed) => {
          set({ railCollapsed });
        },
        showAllThreads: false,
        setShowAllThreads: (showAllThreads) => {
          set({ showAllThreads });
        },
      }),
      {
        name: PREFERENCES_STORAGE_KEY,
        storage: createJSONStorage(() => localStorage),
        partialize: (state) => ({
          theme: state.theme,
          railCollapsed: state.railCollapsed,
          showAllThreads: state.showAllThreads,
        }),
        // Stored data is untrusted: keep only known values.
        merge: (persisted, current) => {
          const stored = typeof persisted === 'object' && persisted !== null ? persisted : {};
          const theme: unknown = 'theme' in stored ? stored.theme : undefined;
          const railCollapsed: unknown = 'railCollapsed' in stored ? stored.railCollapsed : null;
          const showAllThreads: unknown =
            'showAllThreads' in stored ? stored.showAllThreads : false;
          return {
            ...current,
            theme: isThemeSetting(theme) ? theme : current.theme,
            railCollapsed: typeof railCollapsed === 'boolean' ? railCollapsed : null,
            showAllThreads: showAllThreads === true,
          };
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
