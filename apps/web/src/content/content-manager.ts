// The app's open documents (editor live design, "The content manager"): one entry per
// document, holding its content session and its live connection, shared by every lease on
// it, and one socket to the collab server for all of them. Plain TypeScript; `main.tsx`
// creates one and wires the session to `pause` and `resume`.

import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { HocuspocusProviderWebsocket, WebSocketStatus } from '@hocuspocus/provider';
import { openContentSession, type ContentSession } from '../editor/content-session';
import type { ConnectionState } from './connection-state';
import { createContentConnection, type ContentConnection } from './content-connection';
import type { OutdatedStore } from './outdated-store';

export type ContentManager = {
  /** Borrows a document's content. The first borrow opens it; later ones share it. */
  acquire(documentId: Uuid): ContentLease;
  /** Stops every connection and keeps every doc (session dropped, sign-out starting). */
  pause(): void;
  /** Reconnects for this user; for another user, closes everything and adopts the new one. */
  resume(userId: Uuid): void;
  /** Closes everything at once (device cleared, user switched, tests). */
  closeAll(): void;
};

export type ContentLease = {
  readonly session: ContentSession;
  /** The server has the document (its row has a `changeSeq`); connecting may start. Sticky. */
  setOnServer(): void;
  /** The connection's state, for useSyncExternalStore. */
  subscribe(listener: () => void): () => void;
  getState(): ConnectionState;
  /** Gives the document back. Idempotent. */
  release(): void;
};

export const DEFAULT_RELEASE_GRACE_MS = 30_000;

type Entry = {
  readonly documentId: Uuid;
  readonly session: ContentSession;
  readonly connection: ContentConnection;
  readonly listeners: Set<() => void>;
  leases: number;
  loaded: boolean;
  onServer: boolean;
  closed: boolean;
  closeTimer: ReturnType<typeof setTimeout> | null;
};

// One object, so `getState` stays stable for useSyncExternalStore while paused.
const PAUSED: ConnectionState = { kind: 'paused' };

export function createContentManager(options: {
  db: LocalDatabase;
  url: string;
  getToken: () => Promise<string | null>;
  outdated: OutdatedStore;
  schemaVersion?: number;
  retryDelays?: readonly number[];
  releaseGraceMs?: number;
}): ContentManager {
  const { db, getToken, outdated, retryDelays } = options;
  const url = `${options.url}?schemaVersion=${options.schemaVersion ?? CONTENT_SCHEMA_VERSION}`;
  const releaseGraceMs = options.releaseGraceMs ?? DEFAULT_RELEASE_GRACE_MS;
  const entries = new Map<Uuid, Entry>();
  let userId: Uuid | null = null;
  let paused = true;
  let socket: HocuspocusProviderWebsocket | null = null;
  /** Whether an entry needs the socket up; it is down only when none does. */
  let socketWanted = false;

  function openSocket(): HocuspocusProviderWebsocket {
    if (socket !== null) return socket;
    const created = new HocuspocusProviderWebsocket({ url, autoConnect: false });
    // `disconnect` closes asynchronously, and `connect` before the close lands does nothing
    // (the status still says connected), leaving the socket down for good. So a connect
    // asked for during a close happens here, once it has landed.
    created.on('status', ({ status }: { status: WebSocketStatus }) => {
      if (status === WebSocketStatus.Disconnected && socketWanted && !created.shouldConnect) {
        void created.connect();
      }
    });
    socket = created;
    return created;
  }

  function connectSocket(): void {
    const current = openSocket();
    socketWanted = true;
    // Up, or reconnecting by itself; or still closing, and the status handler takes over.
    if (current.shouldConnect || current.status !== WebSocketStatus.Disconnected) return;
    void current.connect();
  }

  function disconnectSocket(): void {
    socketWanted = false;
    socket?.disconnect();
  }

  function notify(entry: Entry): void {
    for (const listener of entry.listeners) listener();
  }

  function eligible(entry: Entry): boolean {
    return !paused && !entry.closed && entry.loaded && entry.onServer && !isRefused(entry);
  }

  /** Refused for good: not retried while the entry lives, whatever pauses and resumes. */
  function isRefused(entry: Entry): boolean {
    return entry.connection.getState().kind === 'refused';
  }

  function startIfEligible(entry: Entry): void {
    if (!eligible(entry)) return;
    connectSocket();
    entry.connection.start();
  }

  function closeEntry(entry: Entry): void {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.closeTimer !== null) clearTimeout(entry.closeTimer);
    entries.delete(entry.documentId);
    entry.listeners.clear();
    // The provider first (it detaches from the socket), then persistence and the doc.
    entry.connection.close();
    entry.session.close();
    if (entries.size === 0) disconnectSocket();
  }

  /** Whether a released entry still has edits to hand to the server. */
  function hasEditsInFlight(entry: Entry): boolean {
    const state = entry.connection.getState();
    return state.kind === 'connected' && !state.readOnly && state.unsyncedChanges > 0;
  }

  function release(entry: Entry): void {
    entry.leases -= 1;
    if (entry.leases > 0) return;
    if (!hasEditsInFlight(entry)) {
      closeEntry(entry);
      return;
    }
    entry.closeTimer = setTimeout(() => {
      closeEntry(entry);
    }, releaseGraceMs);
  }

  function openEntry(documentId: Uuid): Entry {
    const session = openContentSession(db, documentId);
    const entry: Entry = {
      documentId,
      session,
      connection: createContentConnection({
        documentId,
        doc: session.doc,
        socket: openSocket(),
        // Without a session there is nothing to send: pause rather than authenticate with
        // an empty token and retry it. The provider is gone before it could send anything;
        // `resume` starts the connection again.
        getToken: async () => {
          const token = await getToken();
          if (token === null) entry.connection.pause();
          return token;
        },
        onOutdated: (serverVersion) => {
          outdated.report(serverVersion);
        },
        ...(retryDelays === undefined ? {} : { retryDelays }),
      }),
      listeners: new Set(),
      leases: 0,
      loaded: false,
      onServer: false,
      closed: false,
      closeTimer: null,
    };
    entry.connection.subscribe(() => {
      // A released entry closes once its edits are in, or it can no longer send them.
      if (entry.leases === 0 && !hasEditsInFlight(entry)) closeEntry(entry);
      else notify(entry);
    });
    // A session that fails to load never connects; the screen shows the failure.
    session.loaded.then(
      () => {
        entry.loaded = true;
        startIfEligible(entry);
      },
      () => {},
    );
    entries.set(documentId, entry);
    return entry;
  }

  function closeAll(): void {
    for (const entry of [...entries.values()]) closeEntry(entry);
    disconnectSocket();
  }

  return {
    acquire(documentId) {
      const entry = entries.get(documentId) ?? openEntry(documentId);
      if (entry.closeTimer !== null) clearTimeout(entry.closeTimer);
      entry.closeTimer = null;
      entry.leases += 1;
      let released = false;
      return {
        session: entry.session,
        setOnServer() {
          if (entry.onServer) return;
          entry.onServer = true;
          startIfEligible(entry);
        },
        subscribe(listener) {
          entry.listeners.add(listener);
          return () => {
            entry.listeners.delete(listener);
          };
        },
        getState() {
          // A closed entry's session ended (closeAll, another user): its last state is stale.
          if (entry.closed) return PAUSED;
          const state = entry.connection.getState();
          return paused && state.kind !== 'refused' ? PAUSED : state;
        },
        release() {
          if (released || entry.closed) return;
          released = true;
          release(entry);
        },
      };
    },
    pause() {
      if (paused) return;
      paused = true;
      for (const entry of [...entries.values()]) {
        // An entry that never started keeps `waiting` for when the pause ends.
        if (entry.loaded && entry.onServer && !isRefused(entry)) entry.connection.pause();
        notify(entry);
      }
    },
    resume(next) {
      if (userId !== null && userId !== next) closeAll();
      userId = next;
      const wasPaused = paused;
      paused = false;
      // Also when not paused: a connection paused by a refused token starts again now.
      for (const entry of [...entries.values()]) {
        if (wasPaused) notify(entry);
        startIfEligible(entry);
      }
    },
    closeAll,
  };
}
