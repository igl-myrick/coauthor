import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';

// Ephemeral UI state (panels, modals, selection). Later tasks add their
// fields here; data owned by Dexie, Yjs or TanStack Query never goes in it.
export type UiState = Record<never, never>;

export type UiStore = StoreApi<UiState>;

export function createUiStore(): UiStore {
  return createStore<UiState>()(() => ({}));
}

export const UiStoreContext = createContext<UiStore | null>(null);

export function useUiStore<T>(selector: (state: UiState) => T): T {
  const store = useContext(UiStoreContext);
  if (store === null) {
    throw new Error('useUiStore must be used inside UiStoreProvider');
  }
  return useStore(store, selector);
}
