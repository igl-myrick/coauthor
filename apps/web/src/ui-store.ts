import type { Anchor } from '@coauthor/editor/comments';
import type { DroppedKind } from '@coauthor/editor/interchange';
import type { Uuid } from '@coauthor/shared';
import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';

// Ephemeral UI state (panels, modals, selection). Later tasks add their fields here; data
// owned by Dexie, Yjs or TanStack Query never goes in it.
/**
 * The open document's comments area (comments design, 4.10c). Unposted text is kept here, so it
 * survives the margin turning into the panel; leaving the document clears it.
 */
export type CommentUi = {
  /** The side panel or sheet; where the margin shows, the panel over it. */
  panelOpen: boolean;
  panelView: 'open' | 'lost' | 'resolved';
  /** A new thread being written, about the text it was started on. */
  composer: { anchor: Anchor; quote: string; quoteLength: number } | null;
  /**
   * The composer takes focus when it next shows: set when the person opens it, or when it goes
   * while they are in it (the margin turning into the panel). Not when it comes back by itself.
   */
  focusComposer: boolean;
  /** Unposted text: `new` for the composer, `reply:{threadId}`, `edit:{commentId}`. */
  drafts: Readonly<Record<string, string>>;
};

const NO_COMMENT_UI: CommentUi = {
  panelOpen: false,
  panelView: 'open',
  composer: null,
  focusComposer: false,
  drafts: {},
};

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
  /** An import is in progress; shared by every Import button, like `creatingDocument`. */
  importingDocument: boolean;
  /** Claims the import; `false` when one is already in progress. */
  startImportingDocument: () => boolean;
  finishImportingDocument: () => void;
  /**
   * What an import left out, for the new document's banner (import/export design, "The
   * banner"). Shown once, in this tab; never stored.
   */
  importNotices: Readonly<Record<Uuid, readonly DroppedKind[]>>;
  setImportNotice: (id: Uuid, dropped: readonly DroppedKind[]) => void;
  clearImportNotice: (id: Uuid) => void;
  /**
   * Words for a screen reader that must outlast the screen they came from. A new object each
   * time, so the same words are said again.
   */
  appAnnouncement: { text: string } | null;
  announceInApp: (text: string) => void;
  comments: CommentUi;
  setComments: (change: Partial<CommentUi>) => void;
  /** Keeps unposted text, or forgets it with `null`. */
  setDraft: (key: string, body: string | null) => void;
  resetComments: () => void;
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
    importingDocument: false,
    startImportingDocument: () => {
      if (get().importingDocument) return false;
      set({ importingDocument: true });
      return true;
    },
    finishImportingDocument: () => {
      set({ importingDocument: false });
    },
    importNotices: {},
    setImportNotice: (id, dropped) => {
      set({ importNotices: { ...get().importNotices, [id]: dropped } });
    },
    clearImportNotice: (id) => {
      const notices = { ...get().importNotices };
      delete notices[id];
      set({ importNotices: notices });
    },
    appAnnouncement: null,
    announceInApp: (text) => {
      set({ appAnnouncement: { text } });
    },
    comments: NO_COMMENT_UI,
    setComments: (change) => {
      set({ comments: { ...get().comments, ...change } });
    },
    setDraft: (key, body) => {
      const drafts = { ...get().comments.drafts };
      delete drafts[key];
      set({
        comments: {
          ...get().comments,
          drafts: body === null ? drafts : { ...drafts, [key]: body },
        },
      });
    },
    resetComments: () => {
      set({ comments: NO_COMMENT_UI });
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
