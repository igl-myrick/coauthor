// Resetting a doc to the server's version when the server refused edits in it, because the user's
// role was lowered (refused edits design, §2). What was refused is set aside.

import { encodeCopy, looksTheSame } from '@coauthor/editor';
import {
  countRefusedComments,
  restoreAnchors,
  sameComments,
  settleRefusedAnchors,
} from '@coauthor/editor/comments';
import { contentKey, contentStamp, storedContent } from '@coauthor/editor/persistence';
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
  /**
   * The comments, loaded, for a content reset: those on refused text are settled, if the user may
   * still comment. Null when they can't be loaded.
   */
  comments: Y.Doc | null;
  isOutdated: () => boolean;
  /** `fetchServerVersion`. The doc it gives is destroyed here. */
  fetchServer: () => Promise<Y.Doc | null>;
  /**
   * Saves on the device what this tab has, in both docs, that is neither there nor on the server:
   * resetting one closes the other too. Resolves whether nothing like that is left.
   */
  saveUnsaved: () => Promise<boolean>;
  /**
   * Whether another tab has edits to the document that are neither saved nor on the server
   * (`UnsavedLock`). It goes on trying to save them, and the reset waits until it has.
   */
  unsavedElsewhere: () => Promise<boolean>;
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
  /**
   * Whether edits that are saved nowhere would be lost. The caller must try again later, so this
   * makes the outcome `failed`, not `not-now`. This tab's come first: waiting for others with some
   * of its own, two tabs would wait for each other.
   */
  const wouldLose = async () =>
    !(await options.saveUnsaved()) || (await options.unsavedElsewhere());
  // Before reading what is stored, so that it has what is saved here.
  if (await wouldLose()) return 'failed';

  const key = contentKey(documentId, kind);
  const { update: stored, ...since } = await storedContent(db, key);
  // Another tab has reset it, and this session is about to close.
  if (since.replacement !== session.replacement) return 'not-now';

  // The role isn't asked of the comments' connection, which may not be back yet.
  const mayWriteComments = async () =>
    (await loweredRole(db, userId, documentId, 'comments')) === null;
  // What is stored may have edits from another tab that haven't reached this doc, and the doc may
  // have edits that aren't saved yet. One saved from now on changes the stamp, which stops the reset.
  const local = copyOf(session.doc);
  // One made here from now on stops it too, as it may fail to save. What arrives from the server or
  // another tab isn't `local`, and doesn't: someone else typing would put the reset off forever.
  // Yjs's own cleanup of formatting that such a change made redundant is `local` too: it stops
  // this reset, and the next try goes on.
  let edited = false;
  const onUpdate = (
    _update: Uint8Array,
    _origin: unknown,
    _doc: Y.Doc,
    transaction: Y.Transaction,
  ) => {
    if (transaction.local) edited = true;
  };
  session.doc.on('update', onUpdate);
  let server: Y.Doc | null = null;
  let merged: Y.Doc | null = null;
  try {
    if (stored !== null) Y.applyUpdate(local, stored);
    server = await fetchServer();
    if (server === null) return 'failed';
    // The fetch may end before the server says so. This relies on the document's own connection,
    // which had its answer, and so heard of it, before a reset was asked for.
    if (isOutdated()) return 'not-now';
    if (hasIntegrated(Y.snapshot(server), local)) return 'not-now';

    // Others may have written since this device last heard from the server. Only with their changes
    // in both does a comparison show just what was refused.
    merged = copyOf(server, local);
    const refused =
      kind === 'content' ? refusedContent(merged, server) : refusedComments(merged, server, userId);
    if (refused === 'unreadable') return 'not-now';

    const mayComment = await mayWriteComments();
    // Again, as the fetch can take a while. If this saves something, the stamp has changed, and the
    // next try takes it along.
    if (await wouldLose()) return 'failed';
    // `resetToServer` checks these again. Here they keep the threads from being settled for nothing.
    const role = await loweredRole(db, userId, documentId, kind);
    const now = await contentStamp(db, key);
    const changed = now.replacement !== since.replacement || now.lastOwn !== since.lastOwn;
    if (role === null || changed || edited) throw changedMeanwhile();

    // Before the swap: after it, a crash in between would leave them waiting forever.
    const settled =
      kind === 'content' && comments !== null && mayComment
        ? { comments, anchors: settleRefusedAnchors(comments, merged, server, userId) }
        : null;
    let swapped = false;
    try {
      swapped = await resetToServer(db, { userId, documentId, kind, server, since, refused });
    } finally {
      if (!swapped && settled !== null) restoreAnchors(settled.comments, settled.anchors);
    }
    if (!swapped) throw changedMeanwhile();
    return 'reset';
  } finally {
    session.doc.off('update', onUpdate);
    for (const doc of [local, server, merged]) doc?.destroy();
  }
}

const changedMeanwhile = () =>
  new Error('The document, or access to it, changed on this device meanwhile');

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
