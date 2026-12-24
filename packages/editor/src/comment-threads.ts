// Comment threads in a document's comments Y.Doc (spec §7.4). Every read and write goes
// through here. The server checks who may write to the doc, not what they write, so reading
// trusts nothing: whatever is malformed is skipped.

import * as Y from 'yjs';
import { isRun } from './text-move-codec';
import type { LetterRun } from './text-moves';

/**
 * The letters of the content doc a thread is about, as Yjs IDs: a client, a clock and a length
 * for each run of them, in order (spec §7.4). Never rewritten, except by `settleRefusedAnchors`,
 * for letters the server refused (docs/adr/0006).
 */
export type Anchor = readonly number[];

export type Comment = {
  id: string;
  authorId: string;
  /** Empty when deleted. */
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
};

export type Thread = {
  id: string;
  createdBy: string;
  createdAt: string;
  anchor: Anchor;
  quote: string;
  /** The selected text's full length, when `quote` was cut; otherwise `quote.length`. */
  quoteLength: number;
  resolved: { at: string; by: string } | null;
  /** Oldest first, deleted ones included. */
  comments: Comment[];
};

export const MAX_BODY = 10_000;
export const MAX_QUOTE = 500;
/** The most runs an anchor names; of a longer phrase, those at its start and end. */
export const MAX_ANCHOR_RUNS = 500;

/** The threads in a comments doc, by ID. */
export function threadsMap(comments: Y.Doc): Y.Map<unknown> {
  return comments.getMap('threads');
}

/** Every thread with a comment left in it, oldest first (then by ID). */
export function readThreads(comments: Y.Doc): Thread[] {
  const threads: Thread[] = [];
  for (const [id, value] of threadsMap(comments)) {
    const thread = readThread(id, value);
    if (thread?.comments.some((comment) => !comment.deleted)) threads.push(thread);
  }
  return threads.sort((a, b) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id));
}

/**
 * Starts a thread. Like every write here, it is one transaction, and returns false, writing
 * nothing, when it can't be done: no such thread or comment, or a body that is empty or too long.
 */
export function createThread(
  comments: Y.Doc,
  thread: {
    id: string;
    commentId: string;
    authorId: string;
    body: string;
    anchor: Anchor;
    /** The whole selected text; cut here. */
    quote: string;
  },
  now = new Date(),
): boolean {
  const body = cleanBody(thread.body);
  const threads = threadsMap(comments);
  if (body === null || threads.has(thread.id)) return false;
  const createdAt = now.toISOString();
  const quote = cut(thread.quote, MAX_QUOTE);
  comments.transact(() => {
    const list = new Y.Array<unknown>();
    list.push([newComment(thread.commentId, thread.authorId, body, createdAt)]);
    threads.set(
      thread.id,
      new Y.Map<unknown>(
        Object.entries({
          id: thread.id,
          createdBy: thread.authorId,
          createdAt,
          anchor: thread.anchor,
          quote,
          ...(quote.length < thread.quote.length ? { quoteLength: thread.quote.length } : {}),
          comments: list,
        }),
      ),
    );
  });
  return true;
}

/** Adds a comment to a thread, and reopens the thread if it was resolved. */
export function addReply(
  comments: Y.Doc,
  threadId: string,
  reply: { id: string; authorId: string; body: string },
  now = new Date(),
): boolean {
  const body = cleanBody(reply.body);
  const thread = threadAt(comments, threadId);
  const list = thread?.get('comments');
  if (body === null || thread === null || !(list instanceof Y.Array)) return false;
  if (commentAt(comments, threadId, reply.id) !== null) return false;
  comments.transact(() => {
    list.push([newComment(reply.id, reply.authorId, body, now.toISOString())]);
    clearResolved(thread);
  });
  return true;
}

export function editComment(
  comments: Y.Doc,
  threadId: string,
  commentId: string,
  body: string,
  now = new Date(),
): boolean {
  const text = cleanBody(body);
  const comment = commentAt(comments, threadId, commentId);
  if (text === null || comment === null || comment.has('deletedAt')) return false;
  comments.transact(() => {
    comment.set('body', text);
    comment.set('editedAt', now.toISOString());
  });
  return true;
}

/** Marks a comment deleted and empties it, so its text isn't kept in the current state. */
export function deleteComment(
  comments: Y.Doc,
  threadId: string,
  commentId: string,
  now = new Date(),
): boolean {
  const comment = commentAt(comments, threadId, commentId);
  if (comment === null || comment.has('deletedAt')) return false;
  comments.transact(() => {
    comment.set('deletedAt', now.toISOString());
    comment.set('body', '');
  });
  return true;
}

/** Resolves a thread; one already resolved keeps who did it, and when. */
export function resolveThread(
  comments: Y.Doc,
  threadId: string,
  userId: string,
  now = new Date(),
): boolean {
  const thread = threadAt(comments, threadId);
  if (thread === null) return false;
  if (readResolved(thread) !== null) return true;
  comments.transact(() => {
    thread.set('resolvedAt', now.toISOString());
    thread.set('resolvedBy', userId);
  });
  return true;
}

export function reopenThread(comments: Y.Doc, threadId: string): boolean {
  const thread = threadAt(comments, threadId);
  if (thread === null) return false;
  comments.transact(() => clearResolved(thread));
  return true;
}

/** The letters an anchor names. */
export function lettersOf(anchor: Anchor): LetterRun[] {
  const runs: LetterRun[] = [];
  for (let index = 0; index + 2 < anchor.length; index += 3) {
    const [client = 0, clock = 0, length = 0] = anchor.slice(index, index + 3);
    runs.push({ client, clock, length });
  }
  return runs;
}

/** Whether this person may edit or delete a comment: their own, not already deleted. */
export function mayChangeComment(comment: Comment, userId: string): boolean {
  return comment.authorId === userId && !comment.deleted;
}

/** Whether this person may resolve or reopen a thread: its author, or an editor or the owner. */
export function mayResolveThread(thread: Thread, user: { id: string; isEditor: boolean }): boolean {
  return user.isEditor || thread.createdBy === user.id;
}

function readThread(key: string, value: unknown): Thread | null {
  if (!(value instanceof Y.Map)) return null;
  const id: unknown = value.get('id');
  const createdBy: unknown = value.get('createdBy');
  const createdAt: unknown = value.get('createdAt');
  const anchor: unknown = value.get('anchor');
  const quote: unknown = value.get('quote');
  const quoteLength: unknown = value.get('quoteLength');
  const list: unknown = value.get('comments');
  if (id !== key || typeof createdBy !== 'string' || !isDate(createdAt)) return null;
  if (typeof quote !== 'string' || !isAnchor(anchor) || !(list instanceof Y.Array)) return null;
  const comments = new Map<string, Comment>();
  for (const item of list) {
    const comment = readComment(item);
    if (comment !== null && !comments.has(comment.id)) comments.set(comment.id, comment);
  }
  return {
    id: key,
    createdBy,
    createdAt,
    anchor,
    quote,
    quoteLength:
      typeof quoteLength === 'number' &&
      Number.isSafeInteger(quoteLength) &&
      quoteLength > quote.length
        ? quoteLength
        : quote.length,
    resolved: readResolved(value),
    comments: [...comments.values()],
  };
}

function readComment(value: unknown): Comment | null {
  if (!(value instanceof Y.Map)) return null;
  const id: unknown = value.get('id');
  const authorId: unknown = value.get('authorId');
  const body: unknown = value.get('body');
  const createdAt: unknown = value.get('createdAt');
  const editedAt: unknown = value.get('editedAt');
  if (typeof id !== 'string' || typeof authorId !== 'string') return null;
  if (typeof body !== 'string' || !isDate(createdAt)) return null;
  if (editedAt !== undefined && !isDate(editedAt)) return null;
  // Whatever `body` says: an edit made at the same time may have put text back.
  const deleted = value.has('deletedAt');
  return {
    id,
    authorId,
    body: deleted ? '' : cut(body, MAX_BODY),
    createdAt,
    editedAt: editedAt ?? null,
    deleted,
  };
}

function readResolved(thread: Y.Map<unknown>): Thread['resolved'] {
  const at = thread.get('resolvedAt');
  const by = thread.get('resolvedBy');
  return isDate(at) && typeof by === 'string' ? { at, by } : null;
}

function clearResolved(thread: Y.Map<unknown>): void {
  thread.delete('resolvedAt');
  thread.delete('resolvedBy');
}

function threadAt(comments: Y.Doc, id: string): Y.Map<unknown> | null {
  const thread = threadsMap(comments).get(id);
  return thread instanceof Y.Map ? (thread as Y.Map<unknown>) : null;
}

function commentAt(comments: Y.Doc, threadId: string, id: string): Y.Map<unknown> | null {
  const list = threadAt(comments, threadId)?.get('comments');
  if (!(list instanceof Y.Array)) return null;
  for (const item of list) {
    if (item instanceof Y.Map && item.get('id') === id) return item as Y.Map<unknown>;
  }
  return null;
}

function newComment(id: string, authorId: string, body: string, createdAt: string): Y.Map<unknown> {
  return new Y.Map<unknown>(Object.entries({ id, authorId, body, createdAt }));
}

function cleanBody(body: string): string | null {
  const text = body.trim();
  return text === '' || text.length > MAX_BODY ? null : text;
}

/** The first `max` characters, without splitting one made of two code units. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isAnchor(value: unknown): value is Anchor {
  if (!Array.isArray(value) || value.length === 0 || value.length % 3 !== 0) return false;
  if (value.length > 3 * MAX_ANCHOR_RUNS) return false;
  return lettersOf(value as number[]).every(({ client, clock, length }) =>
    isRun(client, clock, length),
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
