// The record of where a document's text moved (docs/adr/0006). The Yjs binding saves many edits
// by deleting text and writing a copy with new Yjs IDs, so the device that makes such an edit
// writes down, in the content doc, which letters became which. Any client can write anything
// there, so reading trusts nothing.
//
// Each editing session adds to its own list, under its Yjs client ID: one chunk an edit, dated
// (text-move-codec.ts). Nothing is ever removed.

import * as Y from 'yjs';
import { dayOf, decodeChunk, encodeChunk } from './text-move-codec';

export const TEXT_MOVES_FIELD = 'textMoveSessions';

/** `length` letters went from one Yjs ID to another: from client and clock, to client and clock. */
export type Move = [
  fromClient: number,
  fromClock: number,
  toClient: number,
  toClock: number,
  length: number,
];

/** Letters with consecutive Yjs IDs. */
export type LetterRun = { client: number; clock: number; length: number };

/** Letters that are the same as those followed. `rank` is the place among them of the first. */
export type TracedRun = { clock: number; length: number; rank: number };

/** Letters by client, in clock order; no letter is there twice. */
export type TracedLetters = ReadonlyMap<number, readonly TracedRun[]>;

type Link = { clock: number; length: number; toClient: number; toClock: number };
/** One client's links by clock, and the furthest end of any link up to each. */
type Links = { sorted: boolean; links: Link[]; ends: number[] };

/** The most steps taken to follow letters, for one thread and for all: far more than real edits need. */
const MAX_STEPS = 100_000;
const MAX_STEPS_FOR_ALL = 400_000;

/** Steps left for following several threads, in the same order on every device. */
export type Budget = { steps: number };

/** The origin of a record's transaction; undo leaves it alone. */
const TEXT_MOVES = Symbol('text moves');

/** Writes down moves that this device's edit made, dated by `time`. */
export function recordMoves(doc: Y.Doc, moves: readonly Move[], time = Date.now()): void {
  if (moves.length === 0) return;
  doc.transact(() => {
    const sessions = sessionsIn(doc);
    const key = String(doc.clientID);
    const found = sessions.get(key);
    // Never replace this session's list. Something else in its place holds nothing to read.
    const own = found instanceof Y.Array ? (found as Y.Array<unknown>) : new Y.Array<unknown>();
    if (own !== found) sessions.set(key, own);
    own.push([encodeChunk(moves, dayOf(time))]);
  }, TEXT_MOVES);
}

/** Every move in the record that can be read, session by session in key order. */
export function readMoves(doc: Y.Doc): Move[] {
  const moves: Move[] = [];
  const sessions = sessionsIn(doc);
  const keys = [...sessions.keys()].sort();
  // Added one at a time: spreading a long list into push overflows the stack.
  for (const key of keys) addMovesOf(moves, sessions.get(key));
  return moves;
}

function sessionsIn(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(TEXT_MOVES_FIELD);
}

/** The moves in a session's chunks, or in some of them; nothing from what isn't a chunk. */
function movesOf(session: unknown, chunks?: Iterable<unknown>): Move[] {
  return addMovesOf([], session, chunks);
}

function addMovesOf(moves: Move[], session: unknown, chunks?: Iterable<unknown>): Move[] {
  if (!(session instanceof Y.Array)) return moves;
  for (const chunk of chunks ?? (session.toArray() as unknown[])) {
    if (!(chunk instanceof Uint8Array)) continue;
    for (const move of decodeChunk(chunk)?.moves ?? []) moves.push(move);
  }
  return moves;
}

/** A content doc's record, kept up to date as moves are written and arrive. */
export class TextMoves {
  /** Goes up with every change to the record. */
  version = 0;
  private readonly sessions: Y.Map<unknown>;
  private byClient = new Map<number, Links>();

  constructor(doc: Y.Doc) {
    this.sessions = sessionsIn(doc);
    this.read(readMoves(doc));
    this.sessions.observeDeep(this.onChange);
  }

  destroy(): void {
    this.sessions.unobserveDeep(this.onChange);
  }

  /**
   * The given letters and every other that a chain of moves joins to them, either way: two
   * devices can copy the same text, so the letter that is left may be neither end's own.
   */
  follow(letters: readonly LetterRun[], budget = this.newBudget()): TracedLetters {
    const traced = new Map<number, TracedRun[]>();
    const queue: (LetterRun & { rank: number })[] = [];
    let rank = 0;
    for (const run of letters) {
      queue.push({ ...run, rank });
      rank += run.length;
    }
    const least = Math.max(0, budget.steps - MAX_STEPS);
    for (let next = 0; next < queue.length; next++) {
      const run = queue[next];
      if (run === undefined) break;
      let runs = traced.get(run.client);
      if (runs === undefined) traced.set(run.client, (runs = []));
      for (const fresh of addUntraced(runs, run)) {
        budget.steps -= 1;
        this.eachLink(run.client, fresh, (link) => {
          if (budget.steps <= least) return false;
          budget.steps -= 1;
          if (link.clock + link.length <= fresh.clock) return true;
          const from = Math.max(fresh.clock, link.clock);
          const to = Math.min(fresh.clock + fresh.length, link.clock + link.length);
          queue.push({
            client: link.toClient,
            clock: link.toClock + from - link.clock,
            length: to - from,
            rank: fresh.rank + from - fresh.clock,
          });
          return true;
        });
      }
    }
    return traced;
  }

  /** Chunks added to a session are read alone; any other change rereads everything. */
  private readonly onChange = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    this.version += 1;
    // A session's first chunk always rereads: Yjs gives no event for a list made in the same
    // transaction, only the map's, so reading added chunks alone would miss it.
    const onlyAdded = events.every(
      (event) =>
        event.target !== this.sessions &&
        event.target.parent === this.sessions &&
        event.changes.deleted.size === 0,
    );
    if (!onlyAdded) {
      this.byClient = new Map();
      this.read(readMoves(this.sessions.doc as Y.Doc));
      return;
    }
    for (const event of events) {
      for (const item of event.changes.added) {
        this.read(movesOf(event.target, item.content.getContent()));
      }
    }
  };

  private read(moves: readonly Move[]): void {
    for (const [fromClient, fromClock, toClient, toClock, length] of moves) {
      this.link(fromClient, { clock: fromClock, length, toClient, toClock });
      this.link(toClient, { clock: toClock, length, toClient: fromClient, toClock: fromClock });
    }
  }

  private link(client: number, link: Link): void {
    const known = this.byClient.get(client);
    if (known === undefined) {
      this.byClient.set(client, { sorted: false, links: [link], ends: [] });
    } else {
      known.links.push(link);
      known.sorted = false;
    }
  }

  newBudget(): Budget {
    return { steps: MAX_STEPS_FOR_ALL };
  }

  /**
   * Every link that could touch a run, until `visit` says to stop; always in the same order for
   * the same moves.
   */
  private eachLink(client: number, run: TracedRun, visit: (link: Link) => boolean): void {
    const known = this.byClient.get(client);
    if (known === undefined) return;
    if (!known.sorted) {
      known.links.sort(compareLinks);
      let end = 0;
      known.ends = known.links.map((link) => (end = Math.max(end, link.clock + link.length)));
      known.sorted = true;
    }
    const { links, ends } = known;
    const last = countBefore(links, run.clock + run.length) - 1;
    for (let index = last; index >= 0 && (ends[index] ?? 0) > run.clock; index--) {
      const link = links[index];
      if (link !== undefined && !visit(link)) return;
    }
  }
}

/** Adds what isn't there of `run` to `runs`, and gives it. */
function addUntraced(runs: TracedRun[], run: TracedRun): TracedRun[] {
  const fresh: TracedRun[] = [];
  const end = run.clock + run.length;
  // The last one that starts at or before it may reach into it.
  let index = Math.max(0, countBefore(runs, run.clock + 1) - 1);
  let clock = run.clock;
  while (clock < end) {
    const next = runs[index];
    if (next !== undefined && next.clock <= clock) {
      clock = Math.max(clock, next.clock + next.length);
      index += 1;
      continue;
    }
    const to = Math.min(end, next?.clock ?? end);
    const part = { clock, length: to - clock, rank: run.rank + clock - run.clock };
    runs.splice(index, 0, part);
    fresh.push(part);
    index += 1;
    clock = to;
  }
  return fresh;
}

/** How many of these, in clock order, start before `clock`. */
export function countBefore(runs: readonly { clock: number }[], clock: number): number {
  let low = 0;
  let high = runs.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((runs[middle]?.clock ?? Infinity) < clock) low = middle + 1;
    else high = middle;
  }
  return low;
}

function compareLinks(a: Link, b: Link): number {
  return (
    a.clock - b.clock || a.length - b.length || a.toClient - b.toClient || a.toClock - b.toClock
  );
}
