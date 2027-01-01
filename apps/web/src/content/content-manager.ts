// The app's open documents (editor live design, "The content manager"): one entry per
// document, holding its two Yjs docs (content and comments), each with its session and its
// live connection, shared by every lease on it, and one socket to the collab server for all of
// them. Plain TypeScript; `main.tsx` creates one and wires the session to `pause` and `resume`.

import { CONTENT_SCHEMA_VERSION, recordSessionUser } from '@coauthor/editor';
import {
  contentKey,
  markUploaded,
  removeBase,
  saveBase,
  settleReceived,
} from '@coauthor/editor/persistence';
import type { DocumentKind, Uuid } from '@coauthor/shared';
import { LocalDatabase, loweredRole } from '@coauthor/sync';
import { HocuspocusProviderWebsocket, WebSocketStatus } from '@hocuspocus/provider';
import type * as Y from 'yjs';
import { openContentSession, type ContentSession } from '../editor/content-session';
import { createBaseKeeper, type BaseKeeper } from './base-keeper';
import type { ConnectionState } from './connection-state';
import {
  createContentConnection,
  type AskDelays,
  type ContentConnection,
} from './content-connection';
import { fetchServerVersion } from './fetch-server-version';
import type { OutdatedStore } from './outdated-store';
import { createPresenceHandle, PRESENCE_GRACE_MS, type PresenceHandle } from './presence-handle';
import { createRefusalWatch, type RefusalWatch } from './refusal-watch';
import { resetRefused, type ResetOutcome } from './reset-refused';
import { createUnsavedLock, type UnsavedLock } from './unsaved-lock';
import { warnUnlessClosing } from './warn-unless-closing';
import { stillHere } from './still-here';

export type ContentManager = {
  /**
   * Borrows a document's content for `userId`, the device's user. The first borrow opens it;
   * later ones for the same user share it. It connects only while the manager is resumed
   * for that user.
   */
  acquire(documentId: Uuid, userId: Uuid): ContentLease;
  /** Stops every connection and keeps every doc (session dropped, sign-out starting). */
  pause(): void;
  /** Connects this user's documents; closes every document opened for anyone else. */
  resume(userId: Uuid): void;
  /** Closes everything at once (device cleared, user switched, tests). */
  closeAll(): void;
  /**
   * The connection of a document already open for `userId`, without opening or connecting
   * anything: `null` when it isn't open for them.
   */
  observe(documentId: Uuid, userId: Uuid): ConnectionWatch | null;
  /**
   * Closes the document now, whatever its leases or edits in flight (leaving it: its content
   * is about to be cleared). Keeps the shared socket. Does nothing if it isn't open.
   */
  discard(documentId: Uuid): void;
  /**
   * Opens a document unseen until the server has what it will take of both docs (background
   * upload design). The caller has checked that the server has the document. Asked for again
   * meanwhile, it is the same upload. Never rejects.
   */
  uploadInBackground(documentId: Uuid, userId: Uuid): Promise<UploadOutcome>;
  /**
   * The open documents with edits that failed to save on this device and that the server isn't
   * known to have: closing them loses those edits (open documents at risk design). Such a document
   * stays open without a screen (save again design, §2).
   */
  unsavedDocuments(): Uuid[];
  /** Called when `unsavedDocuments` may have changed; returns the unsubscribe function. */
  onUnsavedChange(listener: () => void): () => void;
  /**
   * Called when a document has closed because no screen needs it any more, once its open lock is
   * free and what the server has is recorded: a background upload started then finds it closed and
   * takes only what is still waiting. Returns the unsubscribe function.
   */
  onReleased(listener: () => void): () => void;
  /** The documents a screen in this tab has open, with their connections. */
  openDocuments(): OpenDocument[];
  /** Called when `openDocuments` may have changed; returns the unsubscribe function. */
  onOpenChange(listener: () => void): () => void;
};

/** A document a screen has open, with what its lease says of each connection. */
export type OpenDocument = {
  documentId: Uuid;
  content: ConnectionState;
  comments: ConnectionState;
};

export type UploadOutcome =
  /**
   * Everything it could send is in; `refused` are the docs the server takes nothing for. One with
   * edits still to be set aside isn't among them: try again later.
   */
  | { kind: 'finished'; refused: DocumentKind[] }
  /** Dropped, timed out, paused, removed from the device, or closed from elsewhere: try later. */
  | { kind: 'interrupted' }
  /** The stored content can't be loaded. */
  | { kind: 'unreadable' };

/** An open document's connection, for useSyncExternalStore; `null` once it has closed. */
export type ConnectionWatch = {
  subscribe: (listener: () => void) => () => void;
  /** The content's. */
  getState: () => ConnectionState | null;
  /** The comments'. */
  getCommentsState: () => ConnectionState | null;
};

export type ContentLease = {
  /** The content. */
  readonly session: ContentSession;
  /**
   * The comments, which connect once both docs have loaded. Their connection is its own: a
   * commenter's is writable while their content's is read-only.
   */
  readonly comments: { readonly session: ContentSession; getState(): ConnectionState };
  /** Who else has the document open, and where; outlives every reconnect. */
  readonly presence: PresenceHandle;
  /** The server has the document (its row has a `changeSeq`); connecting may start. Sticky. */
  setOnServer(): void;
  /** Called when either connection's state changes, for useSyncExternalStore. */
  subscribe(listener: () => void): () => void;
  /** The content connection's state. */
  getState(): ConnectionState;
  /**
   * Calls `listener` once if the content or the comments are replaced by the server's version, here
   * or in another tab (refused edits design). The document has closed by then: acquire it again.
   * Returns an unsubscribe.
   */
  onReplaced(listener: () => void): () => void;
  /** Gives the document back. Idempotent. */
  release(): void;
};

export const DEFAULT_RELEASE_GRACE_MS = 30_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;
/** As often as the background uploader looks for work. */
export const DEFAULT_RESET_RETRY_MS = 30_000;

/** One of a document's two docs. */
type Channel = {
  readonly session: ContentSession;
  readonly connection: ContentConnection;
  load: 'loading' | 'loaded' | 'failed';
};

/** Keeps an entry open for a background upload, whatever its leases. */
type Hold = {
  readonly outcome: Promise<UploadOutcome>;
  readonly resolve: (outcome: UploadOutcome) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  /** The docs seen connected during the hold: only those can drop. */
  readonly connected: Set<Channel>;
  /**
   * `starting`: the document is being checked (`Entry.check`), or its connections are being started
   * one by one, so what one says may be stale.
   * `finishing`: both docs are finished; what the server has is being recorded, and then what it
   * refused is reset.
   */
  phase: 'starting' | 'running' | 'finishing';
  /** While a doc is being reset: the outcome once it is replaced, which closes the entry. */
  ifReplaced: UploadOutcome | null;
};

type Entry = {
  readonly documentId: Uuid;
  /** The user it was opened for; only their token ever connects it. */
  readonly userId: Uuid;
  readonly content: Channel;
  readonly comments: Channel;
  readonly presence: PresenceHandle;
  /** Stops recording whose session the content's edits are. */
  readonly stopRecordingUser: () => void;
  /** Keeps the content from before this device went offline; `null` until the content has loaded. */
  base: BaseKeeper | null;
  readonly listeners: Set<() => void>;
  /** The leases' own, for when a doc is replaced. */
  readonly replacedListeners: Set<() => void>;
  readonly refusals: RefusalWatch;
  /**
   * A reset has the server's version and is about to swap it in. Closing now could lose the comments
   * it settles first, so an unused entry waits for it.
   */
  swapping: boolean;
  /** Screens only; an entry with none is never present. */
  leases: number;
  hold: Hold | null;
  onServer: boolean;
  /**
   * Opened for an upload, whether the document is still on this device (`stillHere`). Unless it is
   * `null`, nothing connects, a screen's lease included.
   */
  check: 'pending' | 'gone' | null;
  closed: boolean;
  closeTimer: ReturnType<typeof setTimeout> | null;
  /** Settles once every `markUploaded` started so far has; never rejects. */
  marked: Promise<void>;
  /** `null` until the entry first has a lease. `freed` settles once the lock is let go. */
  openLock: { release: () => void; freed: Promise<void> } | null;
  /**
   * Held while `hasUnsaved`: another tab's reset would lose those edits. One for both docs, as
   * replacing either closes both in every tab.
   */
  readonly unsavedLock: UnsavedLock;
};

// One object, so `getState` stays stable for useSyncExternalStore while paused.
const PAUSED: ConnectionState = { kind: 'paused' };
const WAITING: ConnectionState = { kind: 'waiting' };

export function createContentManager(options: {
  db: LocalDatabase;
  url: string;
  getToken: () => Promise<string | null>;
  outdated: OutdatedStore;
  schemaVersion?: number;
  retryDelays?: readonly number[];
  releaseGraceMs?: number;
  /** How long a background upload may take. */
  uploadTimeoutMs?: number;
  /** How long after a failed reset an open document tries again (tests shorten it). */
  resetRetryMs?: number;
  /** How long people who leave stay shown (tests turn it off). */
  presenceGraceMs?: number;
  /** Passed on to every connection (tests shorten them). */
  askDelays?: AskDelays;
  /** Default `navigator.locks`; without either, no open locks are held. */
  locks?: Pick<LockManager, 'request' | 'query'>;
}): ContentManager {
  const { db, getToken, outdated, retryDelays, askDelays } = options;
  // `navigator` has no `locks` outside a secure context, whatever its type says.
  const locks = options.locks ?? ('locks' in navigator ? navigator.locks : undefined);
  const url = `${options.url}?schemaVersion=${options.schemaVersion ?? CONTENT_SCHEMA_VERSION}`;
  const releaseGraceMs = options.releaseGraceMs ?? DEFAULT_RELEASE_GRACE_MS;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  const resetRetryMs = options.resetRetryMs ?? DEFAULT_RESET_RETRY_MS;
  const presenceGraceMs = options.presenceGraceMs ?? PRESENCE_GRACE_MS;
  const entries = new Map<Uuid, Entry>();
  const unsavedListeners = new Set<() => void>();
  const openListeners = new Set<() => void>();
  const releasedListeners = new Set<() => void>();
  let userId: Uuid | null = null;
  let paused = true;
  /** Whether the app has said the session ended; until then, at start, it is just not known. */
  let sessionEnded = false;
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

  /**
   * Ends the socket for good; the next connect builds a new one. Its queue can hold what
   * closed documents sent while offline, which `disconnect` keeps between reconnect attempts,
   * and none of it may go out on a later session's connection.
   */
  function destroySocket(): void {
    socketWanted = false;
    socket?.destroy();
    socket = null;
  }

  function notifyUnsaved(): void {
    for (const listener of unsavedListeners) listener();
  }

  /** Whether a doc has edits that are neither saved on the device nor on the server. */
  function isUnsaved({ session, connection }: Channel): boolean {
    return session.saveFailed && !connection.serverHasAll();
  }

  /** Saves on the device what `isUnsaved` finds; resolves whether nothing is left. */
  async function saveUnsaved(entry: Entry): Promise<boolean> {
    const saved = await Promise.all(
      [entry.content, entry.comments].map(
        async (channel) => !isUnsaved(channel) || (await channel.session.saveMissing()),
      ),
    );
    return saved.every(Boolean);
  }

  function hasUnsaved(entry: Entry): boolean {
    return isUnsaved(entry.content) || isUnsaved(entry.comments);
  }

  /**
   * A save failed, or worked again, or how the server stands to an entry with a failed save may have
   * changed.
   */
  function unsavedChanged(entry: Entry): void {
    if (entry.closed) return;
    entry.unsavedLock.update(hasUnsaved(entry));
    notifyUnsaved();
    closeIfUnused(entry);
  }

  function notifyOpen(): void {
    for (const listener of openListeners) listener();
  }

  function notify(entry: Entry): void {
    for (const listener of entry.listeners) listener();
    if (entry.leases > 0) notifyOpen();
  }

  function eligible(entry: Entry): boolean {
    return !paused && entry.userId === userId && !entry.closed && mayConnect(entry, entry.content);
  }

  /**
   * Whether a doc of the entry can connect, once the manager is resumed for its user. The
   * comments only connect beside the content, and stop with it: a content refusal is about the
   * whole document.
   */
  function mayConnect(entry: Entry, channel: Channel): boolean {
    return (
      entry.onServer &&
      entry.check === null &&
      [entry.content, channel].every((each) => each.load === 'loaded' && !isRefused(each))
    );
  }

  /** Refused for good: not retried while the entry lives, whatever pauses and resumes. */
  function isRefused(channel: Channel): boolean {
    return channel.connection.getState().kind === 'refused';
  }

  function startIfEligible(entry: Entry): void {
    if (!eligible(entry)) return;
    connectSocket();
    entry.content.connection.start();
    if (mayConnect(entry, entry.comments)) entry.comments.connection.start();
  }

  /**
   * Tells every tab the document is open for a screen, until the entry closes: the uploader
   * leaves such documents alone (background upload design).
   */
  function holdOpenLock(entry: Entry): void {
    if (locks === undefined || entry.openLock !== null) return;
    // Released before it is granted, the lock is let go as soon as it is.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    // The request settles only once the browser has let go of the lock.
    const freed = locks
      .request(`coauthor-open:${db.name}:${entry.documentId}`, { mode: 'shared' }, () => released)
      .catch((error: unknown) => {
        console.warn('Holding the lock of an open document failed', error);
      });
    entry.openLock = { release, freed };
  }

  /** Records what the server has of one of the entry's docs. Never throws. */
  function recordUploaded(entry: Entry, kind: DocumentKind, onServer: Y.Snapshot): void {
    const mark = async () => {
      try {
        await markUploaded(db, contentKey(entry.documentId, kind), onServer);
      } catch (error) {
        // The changes stay waiting. Expected when the database went away with the entry.
        if (entry.closed && !db.isOpen()) return;
        warnUnlessClosing(`Recording what the server has of document ${kind} failed`, error);
      }
    };
    entry.marked = Promise.all([entry.marked, mark()]).then(() => undefined);
  }

  function closeEntry(entry: Entry): void {
    if (entry.closed) return;
    const hadUnsaved = hasUnsaved(entry);
    entry.closed = true;
    if (entry.closeTimer !== null) clearTimeout(entry.closeTimer);
    entries.delete(entry.documentId);
    entry.listeners.clear();
    entry.replacedListeners.clear();
    entry.refusals.stop();
    endHold(entry, { kind: 'interrupted' });
    // Before the connection: its closing is no drop.
    entry.base?.stop();
    entry.stopRecordingUser();
    // The providers first (they detach from the socket), then persistence and the docs.
    entry.comments.connection.close();
    entry.content.connection.close();
    entry.presence.destroy();
    entry.comments.session.close();
    entry.content.session.close();
    entry.openLock?.release();
    entry.unsavedLock.update(false);
    if (entries.size === 0) disconnectSocket();
    // Closed under a screen: discarded, replaced, or another user's.
    if (entry.leases > 0) notifyOpen();
    // Those edits went with it.
    if (hadUnsaved) notifyUnsaved();
  }

  /** Whether a connected doc of a released entry still has, or may have, edits to hand over. */
  function hasEditsInFlight(entry: Entry): boolean {
    return [entry.content, entry.comments].some(({ connection }) => {
      const state = connection.getState();
      if (state.kind !== 'connected' || state.readOnly) return false;
      return !(state.synced && state.unsyncedChanges === 0);
    });
  }

  function release(entry: Entry): void {
    entry.leases -= 1;
    if (entry.leases > 0) return;
    // Other people see this user leave now, even while unsent edits keep the entry open.
    entry.presence.setLocalState(null);
    entry.refusals.check();
    if (hasEditsInFlight(entry)) {
      entry.closeTimer = setTimeout(() => {
        entry.closeTimer = null;
        closeIfUnused(entry);
      }, releaseGraceMs);
    }
    closeIfUnused(entry);
    notifyOpen();
  }

  /**
   * Closes an entry with neither a lease nor a hold, once no reset is swapping its content. A
   * released one lingers for its edits in flight, until they are in, it can no longer send them, or
   * its grace period ends. For edits that are saved nowhere it lingers without a limit, as closing
   * loses them (save again design, §2).
   */
  function closeIfUnused(entry: Entry): void {
    if (entry.closed || entry.leases > 0 || entry.hold !== null || entry.swapping) return;
    if (entry.closeTimer !== null && hasEditsInFlight(entry)) return;
    if (hasUnsaved(entry)) return;
    closeEntry(entry);
    void tellReleased(entry);
  }

  /**
   * Only for one that had a lease: a background upload closing its own must not ask for another.
   * Never rejects.
   */
  async function tellReleased(entry: Entry): Promise<void> {
    if (entry.openLock === null) return;
    await Promise.all([entry.openLock.freed, entry.marked]);
    for (const listener of [...releasedListeners]) listener();
  }

  function startHold(entry: Entry): Hold {
    let resolve: Hold['resolve'] = () => undefined;
    const outcome = new Promise<UploadOutcome>((settle) => {
      resolve = settle;
    });
    const timer = setTimeout(() => {
      endHold(entry, { kind: 'interrupted' });
    }, uploadTimeoutMs);
    return { outcome, resolve, timer, connected: new Set(), phase: 'starting', ifReplaced: null };
  }

  /** Ends the entry's hold, if it has one, and closes the entry unless a lease has it. */
  function endHold(entry: Entry, outcome: UploadOutcome): void {
    const { hold } = entry;
    if (hold === null) return;
    entry.hold = null;
    clearTimeout(hold.timer);
    hold.resolve(outcome);
    closeIfUnused(entry);
  }

  /**
   * Connects an entry opened for an upload, once its docs have loaded and its document is still
   * there. Loading adds their rows, so a removal meanwhile (leaving, sign-out, in any tab) would
   * leave them behind: that is why this carries on even if the entry closes. Never rejects.
   */
  async function checkThenUpload(entry: Entry): Promise<void> {
    const { documentId } = entry;
    entry.check = 'pending';
    const loads = await Promise.allSettled([
      entry.content.session.loaded,
      entry.comments.session.loaded,
    ]);
    let here: boolean;
    try {
      here = await stillHere(db, documentId, entry.userId);
    } catch (error) {
      // Not known to be gone, so a screen that has it open meanwhile carries on.
      entry.check = null;
      // Expected when the database went away with the entry.
      if (entry.closed && !db.isOpen()) return;
      console.warn('Checking a document before uploading its changes failed', error);
      endHold(entry, { kind: 'interrupted' });
      startIfEligible(entry);
      return;
    }
    if (!here) {
      // A screen that has it open closes by itself, as after any removal.
      entry.check = 'gone';
      endHold(entry, { kind: 'interrupted' });
      return;
    }
    entry.check = null;
    if (entry.closed) return;
    for (const load of loads) if (load.status === 'rejected') warnUnloaded(entry, load.reason);
    if (entry.hold === null) startIfEligible(entry);
    else startUpload(entry, entry.hold);
  }

  /** The caller has checked that the server has the document. */
  function startUpload(entry: Entry, hold: Hold): void {
    entry.onServer = true;
    startIfEligible(entry);
    hold.phase = 'running';
    // Open already, it may have nothing left to wait for.
    checkHold(entry);
  }

  /** Logs a doc that failed to load for an upload. A screen logs its own. */
  function warnUnloaded(entry: Entry, error: unknown): void {
    if (entry.hold === null || entry.leases > 0) return;
    console.warn('Opening a document to upload its changes failed', error);
  }

  /** How far a hold has got with one of the entry's docs. */
  function uploadProgress(
    hold: Hold,
    channel: Channel,
  ): 'running' | 'uploaded' | 'refused' | 'interrupted' {
    if (channel.load === 'failed') return 'refused';
    const state = channel.connection.getState();
    switch (state.kind) {
      case 'refused':
        return 'refused';
      case 'paused':
      case 'unavailable':
        return 'interrupted';
      case 'waiting':
      case 'connecting':
      case 'offline':
        // Before its first connection it is only on its way: the socket may not be up yet.
        return hold.connected.has(channel) ? 'interrupted' : 'running';
      case 'connected':
        hold.connected.add(channel);
        if (!state.synced) return 'running';
        if (state.readOnly) return 'refused';
        return state.unsyncedChanges === 0 ? 'uploaded' : 'running';
    }
  }

  /** Ends the entry's hold once there is nothing more it can do. */
  function checkHold(entry: Entry): void {
    const { hold } = entry;
    if (hold === null || hold.phase !== 'running') return;
    if (entry.content.load === 'failed') {
      endHold(entry, { kind: 'unreadable' });
      return;
    }
    const content = uploadProgress(hold, entry.content);
    const comments = uploadProgress(hold, entry.comments);
    let refused: DocumentKind[];
    if (isRefused(entry.content)) {
      // About the whole document: the comments stop with it, or never connect.
      refused = ['content', 'comments'];
    } else if (content === 'interrupted' || comments === 'interrupted') {
      endHold(entry, { kind: 'interrupted' });
      return;
    } else if (content === 'running' || comments === 'running') {
      return;
    } else {
      refused = [
        ...(content === 'refused' ? (['content'] as const) : []),
        ...(comments === 'refused' ? (['comments'] as const) : []),
      ];
    }
    hold.phase = 'finishing';
    void finishHold(entry, hold, refused);
  }

  /** Waits for the records, resets what the server refused, and ends the hold. Never rejects. */
  async function finishHold(entry: Entry, hold: Hold, refused: DocumentKind[]): Promise<void> {
    await entry.marked;
    for (const [index, kind] of refused.entries()) {
      // Ended meanwhile, the entry may already have another hold.
      if (entry.hold !== hold) return;
      const standing = refusalOf(entry, kind);
      if (standing === 'unknown') {
        endHold(entry, { kind: 'interrupted' });
        return;
      }
      if (standing === 'settled') continue;
      // Replacing this doc closes the other too. If that one's turn was still to come, the caller
      // mustn't take its refused edits for dealt with.
      const dealtWith = refused.filter(
        (each, at) => at <= index || refusalOf(entry, each) === 'settled',
      );
      hold.ifReplaced = { kind: 'finished', refused: dealtWith };
      const outcome = await entry.refusals.reset(kind);
      if (entry.hold !== hold) return;
      if (outcome === 'failed') {
        endHold(entry, { kind: 'interrupted' });
        return;
      }
      if (outcome === 'reset') {
        endHold(entry, hold.ifReplaced);
        return;
      }
      hold.ifReplaced = null;
    }
    if (entry.hold === hold) endHold(entry, { kind: 'finished', refused });
  }

  /**
   * How a doc the server takes nothing for stands:
   * - `settled`: it has everything, or no reset can help (access is gone, or the doc can't load).
   * - `lacking`: it lacks some of the doc. Only the role on this device says whether it refused that
   *   for good: an outdated app and an owner's document in Trash are read-only too.
   * - `unknown`: the connection has dropped, or the server takes edits again.
   */
  function refusalOf(entry: Entry, kind: DocumentKind): 'settled' | 'lacking' | 'unknown' {
    const { connection, load } = entry[kind];
    // A refusal of the content is about the whole document.
    if (load === 'failed' || isRefused(entry.content) || isRefused(entry[kind])) return 'settled';
    const state = connection.getState();
    if (state.kind !== 'connected' || !state.readOnly || !state.synced) return 'unknown';
    return connection.serverHasAll() ? 'settled' : 'lacking';
  }

  function mayBeRefused(entry: Entry, kind: DocumentKind): boolean {
    return !entry.closed && refusalOf(entry, kind) === 'lacking';
  }

  function watchRefusals(documentId: Uuid, owner: Uuid, entryOf: () => Entry): RefusalWatch {
    return createRefusalWatch({
      // Without a screen, a background upload resets what is refused, and when.
      mayBeRefused: (kind) => entryOf().leases > 0 && mayBeRefused(entryOf(), kind),
      // A content reset needs the comments, to settle those on refused text. Without them they
      // would wait for that text forever. They needn't be connected: what is settled is saved here,
      // and uploads like any comment.
      mayStart: (kind) => kind === 'comments' || entryOf().comments.load !== 'loading',
      watchRole(kind, onRole) {
        const roles = LocalDatabase.liveQuery(() => loweredRole(db, owner, documentId, kind));
        const subscription = roles.subscribe({
          next: (role) => {
            onRole(role !== null);
          },
          // The database closed; there is nothing left to watch.
          error: () => undefined,
        });
        return () => {
          subscription.unsubscribe();
        };
      },
      reset: (kind) => resetDoc(entryOf(), kind),
      retryMs: resetRetryMs,
    });
  }

  /** Never rejects. Once it has reset the doc, `onReplaced` closes the entry. */
  async function resetDoc(entry: Entry, kind: DocumentKind): Promise<ResetOutcome> {
    const { documentId } = entry;
    const outcome = await resetRefused({
      db,
      userId: entry.userId,
      documentId,
      kind,
      session: entry[kind].session,
      comments: entry.comments.load === 'loaded' ? entry.comments.session.doc : null,
      isOutdated: () => outdated.isOutdated(),
      // The lock says no while this tab holds it. It does if an edit has failed since `saveUnsaved`.
      unsavedElsewhere: async () => (await entry.unsavedLock.heldElsewhere()) || hasUnsaved(entry),
      saveUnsaved: () => saveUnsaved(entry),
      fetchServer: async () => {
        const server = await fetchServerVersion({
          documentId,
          kind,
          socket: openSocket(),
          getToken,
          onOutdated: (serverVersion) => {
            outdated.report(serverVersion);
          },
        });
        if (server === null) return null;
        // Closed, paused or disconnected meanwhile: whoever opens or connects it next tries again.
        if (!mayBeRefused(entry, kind)) {
          server.destroy();
          return null;
        }
        entry.swapping = true;
        return server;
      },
      locks,
    });
    entry.swapping = false;
    closeIfUnused(entry);
    return outcome;
  }

  /** One of the docs was replaced, here or in another tab: what is open is no longer saved. */
  function onReplaced(entry: Entry): void {
    if (entry.closed) return;
    // Observers re-read once it is closed, as in `discard`.
    const listeners = [...entry.replacedListeners, ...entry.listeners];
    // First, as closing the entry would interrupt the hold.
    if (entry.hold !== null && entry.hold.ifReplaced !== null) {
      endHold(entry, entry.hold.ifReplaced);
    }
    closeEntry(entry);
    for (const listener of listeners) listener();
  }

  function openChannel(
    documentId: Uuid,
    kind: DocumentKind,
    session: ContentSession,
    onServerHas: (onServer: Y.Snapshot) => void,
    presence?: PresenceHandle,
  ): Channel {
    const connection = createContentConnection({
      documentId,
      kind,
      doc: session.doc,
      socket: openSocket(),
      // Without a session there is nothing to send: pause rather than authenticate with
      // an empty token and retry it. The provider is gone before it could send anything;
      // `resume` starts the connection again.
      getToken: async () => {
        const token = await getToken();
        if (token === null) connection.pause();
        return token;
      },
      onOutdated: (serverVersion) => {
        outdated.report(serverVersion);
      },
      onServerHas,
      stillWaiting: () => settleReceived(db, contentKey(documentId, kind)),
      ...(presence === undefined ? {} : { presence }),
      ...(retryDelays === undefined ? {} : { retryDelays }),
      ...(askDelays === undefined ? {} : { askDelays }),
    });
    return { session, connection, load: 'loading' };
  }

  /** Keeps the base of an entry's content, which has loaded (overlapping edits design, §2). */
  function keepBase(entry: Entry): BaseKeeper {
    const { session, connection } = entry.content;
    const key = contentKey(entry.documentId, 'content');
    const unlessGone = async (write: Promise<void>) => {
      try {
        await write;
      } catch (error) {
        // Expected when the database went away with the entry.
        if (!entry.closed || db.isOpen()) throw error;
      }
    };
    const keeper = createBaseKeeper({
      doc: session.doc,
      standing: () => {
        if (!entry.onServer) return 'unknown';
        const state = connection.getState();
        if (state.kind !== 'connected' || !state.synced) return 'apart';
        // Read-only, it also counts as synced while the server lacks edits. In Trash, or in an
        // outdated app, those still wait to be uploaded.
        return !state.readOnly || connection.serverHasAll() ? 'in-step' : 'apart';
      },
      serverHasAll: () => connection.serverHasAll(),
      save: (state) => unlessGone(saveBase(db, key, state, session.replacement)),
      remove: () => unlessGone(removeBase(db, key)),
    });
    keeper.check();
    return keeper;
  }

  function openEntry(documentId: Uuid, owner: Uuid): Entry {
    const session = openContentSession(db, documentId);
    const presence = createPresenceHandle({ doc: session.doc, graceMs: presenceGraceMs });
    const commentsSession = openContentSession(db, documentId, 'comments');
    // Called only once connected, when the entry exists.
    const onServerHas = (kind: DocumentKind) => (onServer: Y.Snapshot) => {
      recordUploaded(entry, kind, onServer);
    };
    const entry: Entry = {
      documentId,
      userId: owner,
      content: openChannel(documentId, 'content', session, onServerHas('content'), presence),
      comments: openChannel(documentId, 'comments', commentsSession, onServerHas('comments')),
      presence,
      stopRecordingUser: recordSessionUser(session.doc, owner),
      base: null,
      listeners: new Set(),
      replacedListeners: new Set(),
      refusals: watchRefusals(documentId, owner, () => entry),
      swapping: false,
      leases: 0,
      hold: null,
      onServer: false,
      check: null,
      closed: false,
      closeTimer: null,
      marked: Promise.resolve(),
      openLock: null,
      unsavedLock: createUnsavedLock(locks, `coauthor-unsaved:${db.name}:${documentId}`),
    };
    for (const channel of [entry.content, entry.comments]) {
      channel.connection.subscribe(() => {
        // First: what follows may close the entry, and with it the base's keeper.
        if (channel === entry.content) entry.base?.check();
        // A refusal of the comments' own stays as it is, and is shown.
        if (channel === entry.content && isRefused(channel) && !isRefused(entry.comments)) {
          entry.comments.connection.pause();
        }
        checkHold(entry);
        entry.refusals.check();
        closeIfUnused(entry);
        // Closed, it has no listeners left.
        notify(entry);
        // Closed meanwhile, it must not take the lock again.
        if (channel.session.saveFailed && !entry.closed) unsavedChanged(entry);
      });
      channel.session.onSaveChange(() => {
        // What was saved again counts as waiting, though the server may have it already.
        if (!channel.session.saveFailed) channel.connection.recheckWaiting();
        unsavedChanged(entry);
      });
      channel.session.onReplaced(() => {
        onReplaced(entry);
      });
      // Content that fails to load never connects, and the screen shows the failure. Comments
      // that fail to load leave the content working.
      channel.session.loaded.then(
        () => {
          channel.load = 'loaded';
          if (channel === entry.content && !entry.closed) entry.base = keepBase(entry);
          startIfEligible(entry);
          // A content reset may have waited for the comments.
          entry.refusals.check();
        },
        (error: unknown) => {
          channel.load = 'failed';
          // During the check, it may only be that the document was removed.
          if (entry.check === null) warnUnloaded(entry, error);
          checkHold(entry);
          entry.refusals.check();
        },
      );
    }
    entries.set(documentId, entry);
    return entry;
  }

  /** What a lease on the entry shows. */
  function shownState(entry: Entry, channel: Channel): ConnectionState {
    // A closed entry's session ended (closeAll, another user): its last state is stale.
    if (entry.closed) return PAUSED;
    const state = channel.connection.getState();
    const waits = paused || entry.userId !== userId;
    // Its own `paused` also says whether the server's last answer was read-only.
    if (!waits || state.kind === 'refused' || state.kind === 'paused') return state;
    // Starting, before any session is known: waiting, not "Not syncing".
    return userId === null && !sessionEnded ? WAITING : PAUSED;
  }

  function closeAll(): void {
    for (const entry of [...entries.values()]) closeEntry(entry);
    destroySocket();
  }

  return {
    acquire(documentId, owner) {
      const held = entries.get(documentId);
      // Held for another user: the device has switched, and that entry is stale. So is one whose
      // document was removed, if it is back now: what that one holds is no longer saved.
      const stale = held !== undefined && (held.userId !== owner || held.check === 'gone');
      if (stale) closeEntry(held);
      const entry = held !== undefined && !stale ? held : openEntry(documentId, owner);
      if (entry.closeTimer !== null) clearTimeout(entry.closeTimer);
      entry.closeTimer = null;
      entry.leases += 1;
      holdOpenLock(entry);
      // Back after a release: present again (the cursor plugin writes nothing over a null state).
      if (entry.presence.getLocalState() === null) entry.presence.setLocalState({});
      // Open for an upload until now, it may have been refused something already.
      entry.refusals.check();
      if (entry.leases === 1) notifyOpen();
      let released = false;
      return {
        session: entry.content.session,
        comments: {
          session: entry.comments.session,
          getState: () => shownState(entry, entry.comments),
        },
        presence: entry.presence,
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
          return shownState(entry, entry.content);
        },
        onReplaced(listener) {
          if (entry.closed) return () => undefined;
          entry.replacedListeners.add(listener);
          return () => {
            entry.replacedListeners.delete(listener);
          };
        },
        release() {
          if (released || entry.closed) return;
          released = true;
          release(entry);
        },
      };
    },
    pause() {
      const ended = sessionEnded;
      sessionEnded = true;
      if (paused) {
        // At start, no session: what entries show turns from waiting to paused.
        if (!ended && userId === null) for (const entry of entries.values()) notify(entry);
        return;
      }
      paused = true;
      for (const entry of [...entries.values()]) {
        // Whatever its connections had got to: one that never started isn't paused below.
        endHold(entry, { kind: 'interrupted' });
        // An entry that never started keeps `waiting` for when the pause ends.
        for (const channel of [entry.comments, entry.content]) {
          if (mayConnect(entry, channel)) channel.connection.pause();
        }
        notify(entry);
      }
    },
    resume(next) {
      // Nothing opened for anyone else outlives this, including entries acquired before the
      // manager had a user: `next`'s token must never open them.
      let closedOthers = false;
      for (const entry of [...entries.values()]) {
        if (entry.userId === next) continue;
        closeEntry(entry);
        closedOthers = true;
      }
      // What they left queued on the socket must not go out with `next`'s session.
      if (closedOthers) destroySocket();
      sessionEnded = false;
      // What every remaining entry shows changes when it was paused, or waiting for `next`.
      const shownChanges = paused || userId !== next;
      userId = next;
      paused = false;
      // Also when not paused: a connection paused by a refused token starts again now.
      for (const entry of [...entries.values()]) {
        if (shownChanges) notify(entry);
        startIfEligible(entry);
      }
    },
    closeAll,
    observe(documentId, owner) {
      const entry = entries.get(documentId);
      if (entry === undefined || entry.userId !== owner) return null;
      return {
        subscribe(listener) {
          if (entry.closed) return () => undefined;
          entry.listeners.add(listener);
          return () => {
            entry.listeners.delete(listener);
          };
        },
        getState() {
          return entry.closed ? null : shownState(entry, entry.content);
        },
        getCommentsState() {
          return entry.closed ? null : shownState(entry, entry.comments);
        },
      };
    },
    discard(documentId) {
      const entry = entries.get(documentId);
      if (entry === undefined) return;
      // Observers re-read once it is closed (`null`); `closeEntry` drops them unnotified.
      const listeners = [...entry.listeners];
      closeEntry(entry);
      for (const listener of listeners) listener();
    },
    uploadInBackground(documentId, owner) {
      const held = entries.get(documentId);
      // An entry another user's screen still shows is left to them; it never connects.
      if (paused || owner !== userId || (held !== undefined && held.userId !== owner)) {
        return Promise.resolve({ kind: 'interrupted' });
      }
      if (held !== undefined && held.hold !== null) return held.hold.outcome;
      const entry = held ?? openEntry(documentId, owner);
      // Before it connects, so nobody ever sees the user there without a screen.
      if (entry.leases === 0) entry.presence.setLocalState(null);
      const hold = startHold(entry);
      entry.hold = hold;
      if (entry.check === 'gone') endHold(entry, { kind: 'interrupted' });
      // Checked for an earlier upload, it starts this one when that is done.
      else if (entry.check === null) {
        if (entry.onServer) startUpload(entry, hold);
        else void checkThenUpload(entry);
      }
      return hold.outcome;
    },
    unsavedDocuments() {
      return [...entries.values()].filter(hasUnsaved).map(({ documentId }) => documentId);
    },
    onUnsavedChange(listener) {
      unsavedListeners.add(listener);
      return () => {
        unsavedListeners.delete(listener);
      };
    },
    onReleased(listener) {
      releasedListeners.add(listener);
      return () => {
        releasedListeners.delete(listener);
      };
    },
    openDocuments() {
      return [...entries.values()]
        .filter((entry) => entry.leases > 0)
        .map((entry) => ({
          documentId: entry.documentId,
          content: shownState(entry, entry.content),
          comments: shownState(entry, entry.comments),
        }));
    },
    onOpenChange(listener) {
      openListeners.add(listener);
      return () => {
        openListeners.delete(listener);
      };
    },
  };
}
