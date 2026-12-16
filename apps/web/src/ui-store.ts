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
  /**
   * A New document press is in progress. Shared by every New document button, so pressing
   * one and then another before the first finishes creates one document.
   */
  creatingDocument: boolean;
  /** Claims the create; `false` when one is already in progress. */
  startCreatingDocument: () => boolean;
  finishCreatingDocument: () => void;
  /**
   * Words for a screen reader that must outlast the screen they came from. A new object each
   * time, so the same words are said again.
   */
  appAnnouncement: { text: string } | null;
  announceInApp: (text: string) => void;
};

export type UiStore = StoreApi<UiState>;

export function createUiStore(): UiStore {
  return createStore<UiState>()((set, get) => ({
    shareDocumentId: null,
    openShare: (id) => {
      set({ shareDocumentId: id });
    },
    closeShare: () => {
      set({ shareDocumentId: null });
    },
    creatingDocument: false,
    // Reads and sets the store synchronously, so a second press in the same tick sees it.
    startCreatingDocument: () => {
      if (get().creatingDocument) return false;
      set({ creatingDocument: true });
      return true;
    },
    finishCreatingDocument: () => {
      set({ creatingDocument: false });
    },
    appAnnouncement: null,
    announceInApp: (text) => {
      set({ appAnnouncement: { text } });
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
