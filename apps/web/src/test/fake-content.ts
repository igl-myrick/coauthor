// A content manager for UI tests: real content (so the editor loads and saves as in the
// app), no collab server. Tests drive each document's connection state with `setState` and
// read what the app asked of the manager from `calls` and `onServerCalls`. Like the real
// manager, documents belong to the user they were acquired for, and a resume for another
// user closes them; `pause` only records.
import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import type { ConnectionState } from '../content/connection-state';
import type { ContentLease, ContentManager } from '../content/content-manager';
import { createPresenceHandle, type PresenceHandle } from '../content/presence-handle';
import { openContentSession, type ContentSession } from '../editor/content-session';

type Entry = {
  readonly userId: Uuid;
  readonly session: ContentSession;
  readonly comments: ContentSession;
  readonly presence: PresenceHandle;
  readonly listeners: Set<() => void>;
  readonly replacedListeners: Set<() => void>;
  state: ConnectionState;
  commentsState: ConnectionState | null;
  leases: number;
};

const WAITING: ConnectionState = { kind: 'waiting' };

export function fakeContentManager(db: LocalDatabase): {
  manager: ContentManager;
  /** Sets a held document's content connection state and tells its subscribers. */
  setState(documentId: Uuid, state: ConnectionState): void;
  /** The same for its comments'. Until then they follow the content's, as they mostly do. */
  setCommentsState(documentId: Uuid, state: ConnectionState): void;
  /** Sets which documents have edits that are neither saved here nor on the server. */
  setUnsaved(documentIds: Uuid[]): void;
  /** Closes a held document as when its content is replaced, and tells its leases. */
  replace(documentId: Uuid): void;
  /** The document of every `setOnServer` call, in order. */
  onServerCalls: Uuid[];
  /** `acquire:<id>`, `release:<id>`, `discard:<id>`, `upload:<id>`, `pause`, `resume:<userId>`, `closeAll`, in order. */
  calls: string[];
} {
  const entries = new Map<Uuid, Entry>();
  const onServerCalls: Uuid[] = [];
  const calls: string[] = [];
  let unsaved: Uuid[] = [];
  const unsavedListeners = new Set<() => void>();
  const openListeners = new Set<() => void>();
  const releasedListeners = new Set<() => void>();

  function notifyOpen(): void {
    for (const listener of openListeners) listener();
  }

  function close(documentId: Uuid, entry: Entry): void {
    entries.delete(documentId);
    entry.listeners.clear();
    entry.replacedListeners.clear();
    entry.presence.destroy();
    entry.comments.close();
    entry.session.close();
    notifyOpen();
    // As the real manager: edits that weren't saved go with it.
    if (unsaved.includes(documentId)) {
      unsaved = unsaved.filter((each) => each !== documentId);
      for (const listener of unsavedListeners) listener();
    }
  }

  const manager: ContentManager = {
    acquire(documentId, userId): ContentLease {
      calls.push(`acquire:${documentId}`);
      let entry = entries.get(documentId);
      // As the real manager: an entry held for another user is stale, and closes.
      if (entry !== undefined && entry.userId !== userId) {
        close(documentId, entry);
        entry = undefined;
      }
      if (entry === undefined) {
        const session = openContentSession(db, documentId);
        entry = {
          userId,
          session,
          comments: openContentSession(db, documentId, 'comments'),
          presence: createPresenceHandle({ doc: session.doc }),
          listeners: new Set(),
          replacedListeners: new Set(),
          state: WAITING,
          commentsState: null,
          leases: 0,
        };
        entries.set(documentId, entry);
      }
      const held = entry;
      held.leases += 1;
      if (held.leases === 1) notifyOpen();
      let released = false;
      return {
        session: held.session,
        comments: {
          session: held.comments,
          getState: () => held.commentsState ?? held.state,
        },
        presence: held.presence,
        setOnServer() {
          onServerCalls.push(documentId);
        },
        subscribe(listener) {
          held.listeners.add(listener);
          return () => {
            held.listeners.delete(listener);
          };
        },
        getState() {
          return held.state;
        },
        onReplaced(listener) {
          held.replacedListeners.add(listener);
          return () => {
            held.replacedListeners.delete(listener);
          };
        },
        release() {
          if (released) return;
          released = true;
          calls.push(`release:${documentId}`);
          held.leases -= 1;
          // As the real manager with nothing left to send: the last release closes it.
          if (held.leases === 0 && entries.get(documentId) === held) {
            close(documentId, held);
            for (const listener of releasedListeners) listener();
          }
        },
      };
    },
    pause() {
      calls.push('pause');
    },
    resume(userId) {
      calls.push(`resume:${userId}`);
      // As the real manager: nothing opened for another user outlives a resume.
      for (const [documentId, entry] of [...entries]) {
        if (entry.userId !== userId) close(documentId, entry);
      }
    },
    closeAll() {
      calls.push('closeAll');
      for (const [documentId, entry] of [...entries]) close(documentId, entry);
    },
    observe(documentId, userId) {
      const entry = entries.get(documentId);
      if (entry === undefined || entry.userId !== userId) return null;
      return {
        subscribe(listener) {
          entry.listeners.add(listener);
          return () => {
            entry.listeners.delete(listener);
          };
        },
        getState() {
          return entries.get(documentId) === entry ? entry.state : null;
        },
        getCommentsState() {
          return entries.get(documentId) === entry ? (entry.commentsState ?? entry.state) : null;
        },
      };
    },
    discard(documentId) {
      calls.push(`discard:${documentId}`);
      const entry = entries.get(documentId);
      if (entry === undefined) return;
      const listeners = [...entry.listeners];
      close(documentId, entry);
      for (const listener of listeners) listener();
    },
    uploadInBackground(documentId) {
      calls.push(`upload:${documentId}`);
      return Promise.resolve({ kind: 'finished', refused: [] });
    },
    unsavedDocuments: () => [...unsaved],
    onUnsavedChange(listener) {
      unsavedListeners.add(listener);
      return () => {
        unsavedListeners.delete(listener);
      };
    },
    // Every entry here has a lease: the last release closes it.
    openDocuments: () =>
      [...entries].map(([documentId, { state, commentsState }]) => ({
        documentId,
        content: state,
        comments: commentsState ?? state,
      })),
    onReleased(listener) {
      releasedListeners.add(listener);
      return () => {
        releasedListeners.delete(listener);
      };
    },
    onOpenChange(listener) {
      openListeners.add(listener);
      return () => {
        openListeners.delete(listener);
      };
    },
  };

  return {
    manager,
    setState(documentId, state) {
      const entry = entries.get(documentId);
      if (entry === undefined) throw new Error(`${documentId} is not held`);
      entry.state = state;
      for (const listener of entry.listeners) listener();
      notifyOpen();
    },
    setCommentsState(documentId, state) {
      const entry = entries.get(documentId);
      if (entry === undefined) throw new Error(`${documentId} is not held`);
      entry.commentsState = state;
      for (const listener of entry.listeners) listener();
      notifyOpen();
    },
    replace(documentId) {
      const entry = entries.get(documentId);
      if (entry === undefined) throw new Error(`${documentId} is not held`);
      const listeners = [...entry.replacedListeners, ...entry.listeners];
      close(documentId, entry);
      for (const listener of listeners) listener();
    },
    setUnsaved(documentIds) {
      unsaved = documentIds;
      for (const listener of unsavedListeners) listener();
    },
    onServerCalls,
    calls,
  };
}
