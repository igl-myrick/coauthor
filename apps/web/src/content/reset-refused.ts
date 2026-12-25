// Resetting a doc to the server's version when the server refused edits in it, because the user's
// role was lowered (refused edits design, §2). What was refused is set aside.

import { encodeCopy, looksTheSame } from '@coauthor/editor';
import {
  countRefusedComments,
  sameComments,
  settleRefusedAnchors,
} from '@coauthor/editor/comments';
import { contentKey, storedContent } from '@coauthor/editor/persistence';
import type { DocumentKind, Uuid } from '@coauthor/shared';
import { loweredRole, resetToServer, type LocalDatabase } from '@coauthor/sync';
import * as Y from 'yjs';
import type { ContentSession } from '../editor/content-session';
import { hasIntegrated } from './server-answer';

/** `not-now`: nothing is refused, or something doesn't hold yet. `failed`: try again later. */
export type ResetOutcome = 'reset' | 'not-now' | 'failed';

type ResetOptions = {
  db: LocalDatabase;
  userId: Uuid;
  documentId: Uuid;
  kind: DocumentKind;
  /** The doc's, loaded. */
  session: ContentSession;
  /** The comments to settle, for a content reset by someone who may still comment; else null. */
  comments: Y.Doc | null;
  isOutdated: () => boolean;
  /** `fetchServerVersion`. The doc it gives is destroyed here. */
  fetchServer: () => Promise<Y.Doc | null>;
  /** Without Web Locks, tabs may fetch side by side, but still only one of them resets. */
  locks?: Pick<LockManager, 'request'> | undefined;
};

/** Resets the doc if the server refused edits in it, one tab at a time. Never rejects. */
export async function resetRefused(options: ResetOptions): Promise<ResetOutcome> {
  const { db, documentId, kind, locks } = options;
  try {
    if (locks === undefined) return await resetOnce(options);
    return await locks.request(`coauthor-reset:${db.name}:${documentId}:${kind}`, () =>
      resetOnce(options),
    );
  } catch (error) {
    console.warn(`Resetting document ${kind} to the server's version failed`, error);
    return 'failed';
  }
}

async function resetOnce(options: ResetOptions): Promise<ResetOutcome> {
  const { db, userId, documentId, kind, session, comments, fetchServer } = options;
  // An outdated app may write comments, but its content is read-only whatever the role.
  const isOutdated = () => kind === 'content' && options.isOutdated();

  if ((await loweredRole(db, userId, documentId, kind)) === null || isOutdated()) return 'not-now';
  const { update: stored, ...since } = await storedContent(db, contentKey(documentId, kind));
  // Another tab has reset it, and this session is about to close.
  if (since.replacement !== session.replacement) return 'not-now';

  // What is stored may have edits from another tab that haven't reached this doc, and the doc may
  // have edits that aren't saved yet. One saved from now on changes the stamp, which stops the reset.
  const local = copyOf(session.doc);
  let server: Y.Doc | null = null;
  let merged: Y.Doc | null = null;
  try {
    if (stored !== null) Y.applyUpdate(local, stored);
    server = await fetchServer();
    if (server === null) return 'failed';
    if (isOutdated()) return 'not-now';
    if (hasIntegrated(Y.snapshot(server), local)) return 'not-now';

    // Others may have written since this device last heard from the server. Only with their changes
    // in both does a comparison show just what was refused.
    merged = copyOf(server, local);
    const refused =
      kind === 'content' ? refusedContent(merged, server) : refusedComments(merged, server, userId);
    if (refused === 'unreadable') return 'not-now';
    if (kind === 'content' && comments !== null) {
      settleRefusedAnchors(comments, merged, server, userId);
    }
    if (!(await resetToServer(db, { userId, documentId, kind, server, since, refused }))) {
      throw new Error('The document, or access to it, changed on this device meanwhile');
    }
    return 'reset';
  } finally {
    for (const doc of [local, server, merged]) doc?.destroy();
  }
}

/** A new doc with everything these have. */
function copyOf(...docs: Y.Doc[]): Y.Doc {
  const copy = new Y.Doc();
  for (const doc of docs) Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

/** What to set aside, null if nothing visible was lost. */
type Refused = Parameters<typeof resetToServer>[1]['refused'];

/** `unreadable` when the content holds something this app doesn't know, which a copy would lose. */
function refusedContent(merged: Y.Doc, server: Y.Doc): Refused | 'unreadable' {
  let copy: Uint8Array;
  try {
    copy = encodeCopy(merged);
  } catch {
    return 'unreadable';
  }
  return looksTheSame(merged, server) ? null : { copy, comments: 0 };
}

function refusedComments(merged: Y.Doc, server: Y.Doc, userId: Uuid): Refused {
  if (sameComments(merged, server)) return null;
  return { copy: null, comments: countRefusedComments(merged, server, userId) };
}
