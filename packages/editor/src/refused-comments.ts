// What a reset does about comments (refused edits design, §3 and §4): counts the ones the server
// refused, and settles the threads it took on text that it refused.

import * as Y from 'yjs';
import {
  lettersOf,
  MAX_ANCHOR_RUNS,
  readThreads,
  threadsMap,
  type Anchor,
  type Thread,
} from './comment-threads';
import { TextMoves, type LetterRun } from './text-moves';

/** Whether two comments docs show the same threads. */
export function sameComments(a: Y.Doc, b: Y.Doc): boolean {
  return JSON.stringify(readThreads(a)) === JSON.stringify(readThreads(b));
}

/** How many of this person's comments, not deleted, the server never got. */
export function countRefusedComments(local: Y.Doc, server: Y.Doc, userId: string): number {
  const received = commentIds(server);
  return readThreads(local)
    .flatMap(({ comments }) => comments)
    .filter(({ id, authorId, deleted }) => authorId === userId && !deleted && !received.has(id))
    .length;
}

/** Every comment's ID. `readThreads` leaves out threads whose comments are all deleted. */
function commentIds(comments: Y.Doc): Set<unknown> {
  const ids = new Set<unknown>();
  for (const thread of threadsMap(comments).values()) {
    const list: unknown = thread instanceof Y.Map ? thread.get('comments') : null;
    if (!(list instanceof Y.Array)) continue;
    for (const comment of list) if (comment instanceof Y.Map) ids.add(comment.get('id'));
  }
  return ids;
}

/**
 * Points this person's threads away from letters the server refused, which would leave them
 * waiting everywhere forever: at the letters those were copied from, or, when no letter is left,
 * at something that isn't text, so that they read as detached. The one place an anchor is
 * rewritten (docs/adr/0006). `local` and `server` are content docs. Gives how many threads changed.
 */
export function settleRefusedAnchors(
  comments: Y.Doc,
  local: Y.Doc,
  server: Y.Doc,
  userId: string,
): number {
  const moves = new TextMoves(local);
  let settled = 0;
  comments.transact(() => {
    for (const thread of readThreads(comments)) {
      if (thread.createdBy !== userId) continue;
      const anchor = settledAnchor(thread, local, server, moves);
      const stored = threadsMap(comments).get(thread.id);
      if (anchor === null || !(stored instanceof Y.Map)) continue;
      stored.set('anchor', anchor);
      settled += 1;
    }
  });
  moves.destroy();
  return settled;
}

/** The thread's anchor without letters the server lacks; null to leave it as it is. */
function settledAnchor(
  thread: Thread,
  local: Y.Doc,
  server: Y.Doc,
  moves: TextMoves,
): Anchor | null {
  const parts = lettersOf(thread.anchor).map((run) => splitAt(run, server));
  const refused = parts.flatMap(({ lacking }) => (lacking === null ? [] : [lacking]));
  if (refused.length === 0) return null;
  // Text this device never had wasn't refused from here, and may still reach the server.
  if (refused.some((run) => splitAt(run, local).lacking !== null)) return null;

  const originals = originalsOf(refused, server, moves);
  const runs: LetterRun[] = [];
  let rank = 0;
  for (const { had, lacking } of parts) {
    if (had !== null) append(runs, had);
    for (let left = lacking?.length ?? 0; left > 0; left--) {
      const original = originals.get(rank);
      if (original !== undefined) append(runs, { ...original, length: 1 });
      rank += 1;
    }
  }
  return runs.length === 0 ? notText(server) : anchorOf(runs);
}

/** The letters of a run that a doc has, and those it lacks: it has a client's letters up to a clock. */
function splitAt(
  { client, clock, length }: LetterRun,
  doc: Y.Doc,
): { had: LetterRun | null; lacking: LetterRun | null } {
  const count = Math.min(length, Math.max(0, Y.getState(doc.store, client) - clock));
  return {
    had: count === 0 ? null : { client, clock, length: count },
    lacking: count === length ? null : { client, clock: clock + count, length: length - count },
  };
}

/** For each refused letter, by its place among them, the same letter on the server, if there is one. */
function originalsOf(
  refused: readonly LetterRun[],
  server: Y.Doc,
  moves: TextMoves,
): Map<number, { client: number; clock: number }> {
  const originals = new Map<number, { client: number; clock: number }>();
  // Of several copies, the one with the lowest client and clock, which is the first met.
  const traced = [...moves.follow(refused)].sort(([a], [b]) => a - b);
  for (const [client, runs] of traced) {
    for (const { clock, length, rank } of runs) {
      const count = splitAt({ client, clock, length }, server).had?.length ?? 0;
      for (let index = 0; index < count; index++) {
        if (originals.has(rank + index)) continue;
        originals.set(rank + index, { client, clock: clock + index });
      }
    }
  }
  return originals;
}

/** Adds letters at the end, to the last run when they follow on from it. */
function append(runs: LetterRun[], { client, clock, length }: LetterRun): void {
  const last = runs.at(-1);
  if (last?.client === client && last.clock + last.length === clock) last.length += length;
  else runs.push({ client, clock, length });
}

/** Cut as `anchorFor` cuts a long phrase: its start and its end. */
function anchorOf(runs: readonly LetterRun[]): Anchor {
  const half = MAX_ANCHOR_RUNS / 2;
  const kept =
    runs.length <= MAX_ANCHOR_RUNS ? runs : [...runs.slice(0, half), ...runs.slice(-half)];
  return kept.flatMap(({ client, clock, length }) => [client, clock, length]);
}

/**
 * Names something every device gets that holds no letter itself, such as a paragraph: an empty
 * anchor would hide the thread. Null when the server's doc has nothing to name.
 */
function notText(server: Y.Doc): Anchor | null {
  for (const [client, structs] of server.store.clients) {
    for (const item of structs) {
      if (item instanceof Y.Item && item.content instanceof Y.ContentType) {
        return [client, item.id.clock, 1];
      }
    }
  }
  return null;
}
