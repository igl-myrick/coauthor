import type { Uuid } from '@coauthor/shared';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import type { ConnectionState } from '../content/connection-state';
import type { ContentLease, ContentManager } from '../content/content-manager';
import type { PresenceHandle } from '../content/presence-handle';

export type ContentState =
  { status: 'loading' } | { status: 'loaded'; doc: Y.Doc } | { status: 'failed' };

// One object each, so useSyncExternalStore sees a stable state while no lease is held.
const WAITING: ConnectionState = { kind: 'waiting' };
const LOADING: ContentState = { status: 'loading' };
const noSubscription = () => () => undefined;
const waiting = () => WAITING;
const notFailed = () => false;

/** The comments doc, from the moment the content is loaded; empty until its own status says so. */
export type CommentsState = { status: ContentState['status']; doc: Y.Doc | null };

/** A lease whose content has settled, with what it was acquired for. */
type Settled = {
  manager: ContentManager;
  documentId: Uuid;
  userId: Uuid;
  lease: ContentLease;
  value: ContentState;
};

/**
 * Borrows the document's content from the manager while mounted, for `userId` (the device's
 * user), and gives it back on unmount or when the document changes. The doc and the lease's
 * connection are handed out once its stored content is in the doc (the manager connects only
 * then); until then the connection reads `waiting`. Under StrictMode's double mount the
 * first release waits a microtask, so the second acquire finds the entry still held and the
 * editor binds to that one doc.
 *
 * When the content or the comments are replaced (refused edits design), it is `loading` again and
 * the document is borrowed anew. `onReplaced` is called first, while the old page still shows.
 */
export function useContentLease(
  manager: ContentManager,
  documentId: Uuid,
  userId: Uuid,
  onReplaced?: () => void,
): {
  content: ContentState;
  connection: ConnectionState;
  /** Comments that fail to load leave the content working. */
  comments: CommentsState & { connection: ConnectionState };
  /** Saving an edit or a comment on this device has failed (content persistence); it is kept. */
  saveFailed: boolean;
  setOnServer: () => void;
  /** Who else has the document open, once the content is loaded. */
  presence: PresenceHandle | null;
} {
  const [settled, setSettled] = useState<Settled | null>(null);
  const [commentsSettled, setCommentsSettled] = useState<{
    lease: ContentLease;
    status: 'loaded' | 'failed';
  } | null>(null);
  /** How often the document was replaced: each time, it is borrowed again. */
  const [replacements, setReplacements] = useState(0);
  // The latest callback: a new one mustn't borrow the document again.
  const onReplacedRef = useRef(onReplaced);
  useEffect(() => {
    onReplacedRef.current = onReplaced;
  }, [onReplaced]);

  useEffect(() => {
    const lease = manager.acquire(documentId, userId);
    const held = { manager, documentId, userId, lease };
    let current = true;
    const stopReplaced = lease.onReplaced(() => {
      // Also while it was loading: that load now fails, which is no failure to show.
      current = false;
      onReplacedRef.current?.();
      setSettled(null);
      setCommentsSettled(null);
      setReplacements((count) => count + 1);
    });
    lease.session.loaded.then(
      () => {
        if (current) setSettled({ ...held, value: { status: 'loaded', doc: lease.session.doc } });
      },
      (error: unknown) => {
        if (!current) return;
        console.warn('Opening document content failed', error);
        setSettled({ ...held, value: { status: 'failed' } });
      },
    );
    lease.comments.session.loaded.then(
      () => {
        if (current) setCommentsSettled({ lease, status: 'loaded' });
      },
      (error: unknown) => {
        if (!current) return;
        console.warn('Opening document comments failed', error);
        setCommentsSettled({ lease, status: 'failed' });
      },
    );
    return () => {
      current = false;
      stopReplaced();
      // Released a microtask late: StrictMode re-runs this effect at once, and its acquire
      // must find the entry still held, or the manager closes it and opens a fresh doc.
      queueMicrotask(() => {
        lease.release();
      });
    };
  }, [manager, documentId, userId, replacements]);

  // A lease settled for other arguments is never handed out.
  const own =
    settled !== null &&
    settled.manager === manager &&
    settled.documentId === documentId &&
    settled.userId === userId
      ? settled
      : null;
  const lease = own?.lease ?? null;

  const subscribe = useCallback(
    (listener: () => void) => (lease === null ? noSubscription() : lease.subscribe(listener)),
    [lease],
  );
  const getState = useCallback(() => (lease === null ? waiting() : lease.getState()), [lease]);
  const connection = useSyncExternalStore(subscribe, getState);
  const getCommentsState = useCallback(
    () => (lease === null ? waiting() : lease.comments.getState()),
    [lease],
  );
  const commentsConnection = useSyncExternalStore(subscribe, getCommentsState);

  const subscribeSaveFailed = useCallback(
    (listener: () => void) => {
      if (lease === null) return noSubscription();
      const stops = [lease.session, lease.comments.session].map((s) => s.onSaveFailed(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [lease],
  );
  const getSaveFailed = useCallback(
    () =>
      lease === null ? notFailed() : lease.session.saveFailed || lease.comments.session.saveFailed,
    [lease],
  );
  const saveFailed = useSyncExternalStore(subscribeSaveFailed, getSaveFailed);

  const setOnServer = useCallback(() => {
    lease?.setOnServer();
  }, [lease]);

  return {
    content: own?.value ?? LOADING,
    connection,
    comments: {
      status:
        lease !== null && commentsSettled?.lease === lease ? commentsSettled.status : 'loading',
      doc: lease?.comments.session.doc ?? null,
      connection: commentsConnection,
    },
    saveFailed,
    setOnServer,
    presence: lease?.presence ?? null,
  };
}
