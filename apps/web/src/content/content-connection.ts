// The live connection of one of a document's two Yjs docs, its content or its comments: a
// Hocuspocus provider on the app's shared socket, its state, and what to do with each of the
// server's answers (editor live design, "Refusals"). Plain TypeScript; the content manager owns
// it.

import { documentName, isFinalRefusal, type DocumentKind, type Uuid } from '@coauthor/shared';
import {
  HocuspocusProvider,
  WebSocketStatus,
  type HocuspocusProviderWebsocket,
} from '@hocuspocus/provider';
import type * as Y from 'yjs';
import { parseAccessChangedMessage } from './access-changed';
import type { ConnectionState } from './connection-state';
import { parseOutdatedMessage } from './outdated-store';
import type { PresenceHandle } from './presence-handle';
import { createAnswerReader, type ServerAnswer } from './server-answer';

export type ContentConnection = {
  getState(): ConnectionState;
  /** Called after every state change, and as `serverHasAll` says; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /**
   * Whether the server has said it has everything now in the doc. Listeners are also called when
   * this becomes true.
   */
  serverHasAll(): boolean;
  /**
   * What this device has saved changed without a change to the doc: looks for changes still waiting,
   * as after a received change, and asks the server if there are any.
   */
  recheckWaiting(): void;
  /** Connects, unless already connecting or refused; ends a wait for a retry. */
  start(): void;
  /** Stops the connection and any retry; the state is `paused` until `start`. */
  pause(): void;
  /** Stops for good; no further state changes. */
  close(): void;
};

export const DEFAULT_RETRY_DELAYS: readonly number[] = [5000, 10_000, 20_000, 40_000, 60_000];

export type AskDelays = { again: readonly number[]; afterChange: number; afterReceived: number };

/**
 * Waits before asking the server again what it has: while it lacks some of the doc (the last
 * repeats), and after the user's own last change (background upload design). A received change is
 * looked at on this device first, `afterReceived` later (open documents at risk design).
 */
export const DEFAULT_ASK_DELAYS: AskDelays = {
  again: [0, 300, 600, 1200, 2400, 5000],
  afterChange: 3000,
  afterReceived: 5000,
};

/** Whether an update with this origin came from the server: a provider applied it. */
export function isFromServer(origin: unknown): boolean {
  return origin instanceof HocuspocusProvider;
}

export function createContentConnection(options: {
  documentId: Uuid;
  kind: DocumentKind;
  doc: Y.Doc;
  socket: HocuspocusProviderWebsocket;
  /** The current access token, or `null` without a session. */
  getToken: () => Promise<string | null>;
  onOutdated: (serverVersion: number) => void;
  /**
   * Takes over each provider's awareness, so presence outlives the provider. Without one the
   * connection carries no presence. Presence is also what keeps the socket from looking idle,
   * so such a connection belongs beside one that has it.
   */
  presence?: PresenceHandle;
  retryDelays?: readonly number[];
  /** Called with what the server has, each time it answers; changes it sent are already applied. */
  onServerHas?: (onServer: Y.Snapshot) => void;
  /**
   * Whether saved changes still wait for the server. Asked a while after a received change, so that
   * someone else's typing asks the server nothing unless it has to. Without it, nothing waits.
   */
  stillWaiting?: () => Promise<boolean>;
  /** Tests shorten these. */
  askDelays?: AskDelays;
}): ContentConnection {
  const {
    documentId,
    kind,
    doc,
    socket,
    getToken,
    onOutdated,
    presence,
    onServerHas,
    stillWaiting,
  } = options;
  const retryDelays = options.retryDelays ?? DEFAULT_RETRY_DELAYS;
  const askDelays = options.askDelays ?? DEFAULT_ASK_DELAYS;
  const answers = createAnswerReader();
  const listeners = new Set<() => void>();
  let state: ConnectionState = { kind: 'waiting' };
  let provider: HocuspocusProvider | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryIndex = 0;
  let askAgainTimer: ReturnType<typeof setTimeout> | null = null;
  let askAgainIndex = 0;
  let afterChangeTimer: ReturnType<typeof setTimeout> | null = null;
  let afterReceivedTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  /** The server's last answer was read-only; every disconnected state carries it on. */
  let wasReadOnly = false;
  /** Outlives a dropped connection: what the server had, it still has. */
  let serverHasAll = false;

  function setState(next: ConnectionState): void {
    if (closed) return;
    if (next.kind === 'connected') wasReadOnly = next.readOnly;
    state = next;
    for (const listener of listeners) listener();
  }

  /**
   * Returns whether the state still stands: a listener may close, pause or start the connection
   * as it is told, and whatever was to follow is then no longer wanted.
   */
  function setDisconnected(kind: 'paused' | 'connecting' | 'offline' | 'unavailable'): boolean {
    const next: ConnectionState = { kind, ...(wasReadOnly ? { wasReadOnly } : {}) };
    setState(next);
    return !closed && state === next;
  }

  function setConnected(
    update: Partial<{ readOnly: boolean; synced: boolean; unsyncedChanges: number }>,
  ): void {
    if (state.kind === 'connected') setState({ ...state, ...update });
  }

  function clearRetry(): void {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function clearAskAgain(): void {
    if (askAgainTimer !== null) clearTimeout(askAgainTimer);
    askAgainTimer = null;
  }

  function clearAfterChange(): void {
    if (afterChangeTimer !== null) clearTimeout(afterChangeTimer);
    afterChangeTimer = null;
  }

  /** Runs `stillWaiting`, which also records what was received as uploaded. Never rejects. */
  async function checkWaiting(): Promise<boolean> {
    try {
      return (await stillWaiting?.()) ?? false;
    } catch (error) {
      // Expected when the database goes away with the document.
      if (!closed) console.warn(`Checking what of document ${kind} is waiting failed`, error);
      return false;
    }
  }

  /**
   * Checks now instead, without asking the server: left until later, received changes could lose
   * their marks first, and wait for no reason.
   */
  function endAfterReceived(): void {
    if (afterReceivedTimer === null) return;
    clearTimeout(afterReceivedTimer);
    afterReceivedTimer = null;
    void checkWaiting();
  }

  /** The connection dropped: the next one asks from the start. */
  function resetAsking(): void {
    clearAskAgain();
    clearAfterChange();
    endAfterReceived();
    askAgainIndex = 0;
    answers.reset();
  }

  function askServer(): void {
    if (state.kind === 'connected') provider?.forceSync();
  }

  function askAgainLater(): void {
    clearAskAgain();
    const delay = askDelays.again[Math.min(askAgainIndex, askDelays.again.length - 1)] ?? 5000;
    askAgainIndex += 1;
    askAgainTimer = setTimeout(() => {
      askAgainTimer = null;
      askServer();
    }, delay);
  }

  function askAfterChange(): void {
    clearAfterChange();
    afterChangeTimer = setTimeout(() => {
      afterChangeTimer = null;
      askOnceSent();
    }, askDelays.afterChange);
  }

  /**
   * Asking resets the provider's count, which would hide edits still on their way: wait for them
   * first. On a read-only connection they are never acknowledged, so there it asks.
   */
  function askOnceSent(): void {
    if (
      state.kind === 'connected' &&
      !state.readOnly &&
      (!state.synced || state.unsyncedChanges > 0)
    ) {
      askAfterChange();
    } else {
      askServer();
    }
  }

  /**
   * Looks on this device for changes still waiting, and asks the server only if there are any. More
   * changes received meanwhile don't put it off.
   */
  function checkAfterReceived(): void {
    if (stillWaiting === undefined || afterReceivedTimer !== null) return;
    afterReceivedTimer = setTimeout(() => {
      afterReceivedTimer = null;
      const asking = provider;
      void checkWaiting().then((waiting) => {
        // After an own change it asks anyway; a new connection has asked already.
        if (waiting && afterChangeTimer === null && provider === asking) askOnceSent();
      });
    }, askDelays.afterReceived);
  }

  function onDocUpdate(_update: Uint8Array, origin: unknown): void {
    if (isFromServer(origin)) {
      checkAfterReceived();
    } else {
      serverHasAll = false;
      askAfterChange();
    }
  }

  /** The server said what it has, and any changes it sent are applied. */
  function onAnswer(from: HocuspocusProvider, answer: ServerAnswer): void {
    if (provider !== from || state.kind !== 'connected') return;
    // Before `synced`: a document may close on it, and waits for the records started by then.
    try {
      onServerHas?.(answer.onServer);
    } catch (error) {
      console.warn(`Handing on what the server has of document ${kind} failed`, error);
    }
    if (closed) return;
    const hasAll = answer.hasAllOf(doc);
    if (hasAll !== serverHasAll) {
      serverHasAll = hasAll;
      if (hasAll) for (const listener of listeners) listener();
    }
    // Once synced it stays so until the connection drops; later edits only raise the count.
    if (provider !== from || state.kind !== 'connected' || state.synced) return;
    // A read-only server never takes this device's edits, so any answer is the last word.
    if (state.readOnly || hasAll) {
      clearAskAgain();
      // Asking reset the count, so earlier acknowledgements may have used it up. Count one again
      // for what is still outstanding:
      // - writable: the provider's reply to this answer, not acknowledged yet, whose
      //   acknowledgement would otherwise hide the next edit. It is the only one, except when
      //   another tab delivered the same changes: this connection's redundant updates may then
      //   still be unacknowledged for about one round trip.
      // - read-only and lacking some of the doc: the edits the server refused, which it never
      //   acknowledges.
      if (from.unsyncedChanges === 0 && (!state.readOnly || !hasAll)) {
        from.incrementUnsyncedChanges();
      }
      setConnected({ synced: true });
    } else {
      askAgainLater();
    }
  }

  /**
   * Destroying detaches the provider from the shared socket. Each provider has its own
   * routing key (`sessionAwareness`), so a later one for this document never inherits what
   * the server still holds for this one.
   */
  function dropProvider(): void {
    const current = provider;
    provider = null;
    resetAsking();
    if (current !== null) presence?.detach();
    current?.destroy();
  }

  function scheduleRetry(): void {
    clearRetry();
    const delay = retryDelays[Math.min(retryIndex, retryDelays.length - 1)] ?? 60_000;
    retryIndex += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  }

  function onRefused(reason: string): void {
    dropProvider();
    if (isFinalRefusal(reason)) {
      if (reason === 'invalid_name') {
        console.error('collab: the server refused a document name', { documentId, kind });
      }
      setState({ kind: 'refused', reason });
      return;
    }
    // `unauthorized` waits for a new token, but also retries on the delays: the server says
    // it when it can't fetch the signing keys, which a refresh wouldn't fix.
    if (setDisconnected(reason === 'unauthorized' ? 'paused' : 'unavailable')) scheduleRetry();
  }

  /**
   * The server closed this document's connection while it was open (access changes design):
   * access changed, or Hocuspocus closed it for its own reasons.
   */
  function onServerClose(reason: string): void {
    if (reason === 'reconnect') {
      // Write access was raised: a fresh connection syncs what the old one refused.
      wasReadOnly = false;
      dropProvider();
      connect();
    } else if (isFinalRefusal(reason)) {
      onRefused(reason);
    } else {
      // `unavailable`, or a reason this app doesn't know: never sit `connected` while
      // nothing syncs; try again on the delays.
      onRefused('unavailable');
    }
  }

  function connect(): void {
    if (closed || provider !== null || state.kind === 'refused') return;
    clearRetry();
    if (!setDisconnected(socket.status === WebSocketStatus.Disconnected ? 'offline' : 'connecting'))
      return;
    const created = new HocuspocusProvider({
      name: documentName(documentId, kind),
      document: doc,
      websocketProvider: socket,
      sessionAwareness: true,
      ...(presence === undefined ? { awareness: null } : {}),
      // A function, so every authentication (reconnects included) uses a fresh token.
      token: async () => (await getToken()) ?? '',
      onAuthenticated: ({ scope }) => {
        retryIndex = 0;
        presence?.setLive(true);
        setState({
          kind: 'connected',
          readOnly: scope === 'readonly',
          synced: false,
          unsyncedChanges: created.unsyncedChanges,
        });
      },
      onAuthenticationFailed: ({ reason }) => {
        onRefused(reason);
      },
      onClose: ({ event }) => {
        // The shared socket's own close reaches here too, after it has marked itself
        // disconnected; `onStatus` handles that one.
        if (provider !== created || socket.status === WebSocketStatus.Disconnected) return;
        onServerClose(event.reason);
      },
      onMessage: ({ message }) => {
        if (provider !== created) return;
        const answer = answers.read(message);
        // The provider applies the message right after this event.
        if (answer !== null) {
          queueMicrotask(() => {
            onAnswer(created, answer);
          });
        }
      },
      onUnsyncedChanges: ({ number }) => {
        setConnected({ unsyncedChanges: number });
      },
      onStatus: ({ status }) => {
        if (status === WebSocketStatus.Disconnected) {
          presence?.setLive(false);
          resetAsking();
          setDisconnected('offline');
        }
        // A reconnect stays "offline" until the provider authenticates again.
        else if (status === WebSocketStatus.Connecting && state.kind !== 'offline') {
          setDisconnected('connecting');
        }
      },
      onStateless: ({ payload }) => {
        if (parseAccessChangedMessage(payload)) {
          setConnected({ readOnly: true });
          return;
        }
        const serverVersion = parseOutdatedMessage(payload);
        if (serverVersion !== null) onOutdated(serverVersion);
      },
    });
    provider = created;
    // Before it attaches, so its first state already goes out above the last clock.
    if (created.awareness !== null) presence?.adopt(created.awareness);
    // With a shared socket the provider doesn't attach itself.
    created.attach();
  }

  doc.on('update', onDocUpdate);

  return {
    getState: () => state,
    serverHasAll: () => serverHasAll,
    recheckWaiting() {
      if (!closed) checkAfterReceived();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (closed || state.kind === 'refused') return;
      // `start` on a waiting retry connects now (a refreshed token, a resume).
      if (provider === null) connect();
    },
    pause() {
      if (closed) return;
      clearRetry();
      dropProvider();
      setDisconnected('paused');
    },
    close() {
      if (closed) return;
      // First, so nothing the teardown triggers can change the state.
      closed = true;
      doc.off('update', onDocUpdate);
      clearRetry();
      dropProvider();
      listeners.clear();
    },
  };
}
