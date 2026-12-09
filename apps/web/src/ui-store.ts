import type { Uuid } from '@coauthor/shared';
import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';

// Ephemeral UI state (panels, modals, selection). Later tasks add their fields here; data
// owned by Dexie, Yjs or TanStack Query never goes in it.
export type UiState = {
  /** The document the share dialog is open for, or `null` while it is closed. */
  shareDocumentId: Uuid | null;
  openShare: (id: Uuid) => void;
  closeShare: () => void;
};

export type UiStore = StoreApi<UiState>;

export function createUiStore(): UiStore {
  return createStore<UiState>()((set) => ({
    shareDocumentId: null,
    openShare: (id) => {
      set({ shareDocumentId: id });
    },
    closeShare: () => {
      set({ shareDocumentId: null });
    },
  }));
}

export const UiStoreContext = createContext<UiStore | null>(null);

export function useUiStore<T>(selector: (state: UiState) => T): T {
  const store = useContext(UiStoreContext);
  if (store === null) {
    throw new Error('useUiStore must be used inside UiStoreProvider');
  }
  return useStore(store, selector);
}
