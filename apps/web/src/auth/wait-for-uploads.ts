// The wait before a sign-out asks (sign-out design, "Signing out"): what would upload by itself
// in a few seconds shouldn't be asked about.

import type { Uuid } from '@coauthor/shared';
import {
  documentsAtRisk,
  watchDocumentsAtRisk,
  type DocumentAtRisk,
  type LocalDatabase,
} from '@coauthor/sync';
import type { ContentManager } from '../content/content-manager';
import type { SessionStatusStore } from './session-status';

/**
 * How long it waits at most. An open document asks the server what it has 3 seconds after the
 * user's last change, and looks at received ones within 5, so this leaves time for that and the
 * sync.
 */
export const UPLOAD_WAIT_MS = 10_000;

/**
 * Syncs and uploads, and resolves with the documents still at risk: none as soon as everything
 * is in, or whatever is left when the time is up or waiting can't help (offline, no session,
 * only rejected creates, changes set aside and refused ones).
 */
export async function waitForUploads({
  db,
  content,
  syncNow,
  uploadNow,
  sessionStatus,
  onWaiting,
  knownNotices,
  signal,
}: {
  db: LocalDatabase;
  content: Pick<ContentManager, 'unsavedDocuments' | 'onUnsavedChange'>;
  syncNow: () => void;
  uploadNow: () => void;
  sessionStatus: SessionStatusStore;
  /** Called once, only if there is something to wait for. */
  onWaiting: () => void;
  /** `noticesWithoutCopy` from when the sign-out began: a newer one is listed. */
  knownNotices: readonly Uuid[];
  /** Aborting rejects with the signal's reason. */
  signal: AbortSignal;
}): Promise<DocumentAtRisk[]> {
  const canHelp = (documents: readonly DocumentAtRisk[]) =>
    navigator.onLine &&
    sessionStatus.getState().hasSession === true &&
    documents.some(({ unsent, rejected }) => unsent && !rejected);

  const unsaved = () => content.unsavedDocuments();
  const atRisk = () => documentsAtRisk(db, { unsaved: unsaved(), knownNotices });
  const first = await atRisk();
  signal.throwIfAborted();
  if (!canHelp(first)) return first;

  const stops: (() => void)[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, UPLOAD_WAIT_MS);
      stops.push(() => {
        clearTimeout(timer);
      });
      const onAbort = () => {
        reject(signal.reason as Error);
      };
      signal.addEventListener('abort', onAbort);
      stops.push(() => {
        signal.removeEventListener('abort', onAbort);
      });
      const onOffline = () => {
        resolve();
      };
      window.addEventListener('offline', onOffline);
      stops.push(() => {
        window.removeEventListener('offline', onOffline);
      });
      stops.push(
        sessionStatus.subscribe(({ hasSession }) => {
          if (hasSession !== true) resolve();
        }),
      );

      // The uploader skips a document the server doesn't have yet, so it is asked again once
      // one gets there.
      let onlyHere = idsOnlyHere(first);
      const onDocuments = (documents: readonly DocumentAtRisk[]) => {
        if (!canHelp(documents)) {
          resolve();
          return;
        }
        const now = idsOnlyHere(documents);
        const arrived = documents.some(
          ({ documentId }) => onlyHere.has(documentId) && !now.has(documentId),
        );
        onlyHere = now;
        if (arrived) uploadNow();
      };
      stops.push(watchDocumentsAtRisk(db, onDocuments, reject, { unsaved, knownNotices }));
      stops.push(
        content.onUnsavedChange(() => {
          atRisk().then((documents) => {
            if (!canHelp(documents)) resolve();
          }, reject);
        }),
      );

      onWaiting();
      syncNow();
      uploadNow();
    });
  } finally {
    for (const stop of stops) stop();
  }
  // Read again: a database that closed meanwhile only went quiet, and rejects here.
  const left = await atRisk();
  signal.throwIfAborted();
  return left;
}

function idsOnlyHere(documents: readonly DocumentAtRisk[]): ReadonlySet<Uuid> {
  return new Set(documents.filter(({ onlyHere }) => onlyHere).map(({ documentId }) => documentId));
}
