// Where a comment thread is in the open document (comments design, "Where a highlight is"): the
// letters its anchor names, and any that the document's record of moves says are the same ones.

import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import * as Y from 'yjs';
import { lettersOf, MAX_ANCHOR_RUNS, type Anchor, type Thread } from './comment-threads';
import { runsOfBlocks, type DocumentLetters } from './document-letters';
import { countBefore, type LetterRun, type TracedLetters } from './text-moves';
import { documentText, type DocumentText } from './text-recording';

export type Range = { from: number; to: number };

export type Placement =
  | ({ status: 'placed' } & Range)
  /** Its text is gone. */
  | { status: 'detached' }
  /** It names text this device hasn't received. */
  | { status: 'waiting' };

const DETACHED: Placement = { status: 'detached' };
const WAITING: Placement = { status: 'waiting' };

/** The characters in a selection, from its first to its last; null when it holds none. */
export function textRange(doc: ProseMirrorNode, selection: Range): Range | null {
  let range: Range | null = null;
  doc.nodesBetween(selection.from, selection.to, (node, pos) => {
    if (!node.isText) return;
    const from = Math.max(selection.from, pos);
    const to = Math.min(selection.to, pos + node.nodeSize);
    if (from < to) range = { from: range?.from ?? from, to };
  });
  return range;
}

/** A range's text, with a line break between blocks and for a hard break. */
export function quoteOf(doc: ProseMirrorNode, range: Range): string {
  return doc.textBetween(range.from, range.to, '\n', (leaf) =>
    leaf.type.name === 'hardBreak' ? '\n' : '',
  );
}

/** An anchor for the characters in a range. Null when there are none, or they can't be named. */
export function anchorFor(state: EditorState, range: Range): Anchor | null {
  const text = documentText(state);
  if (text === null) return null;
  const { blocks, starts } = text.letters;
  const runs: LetterRun[] = [];
  for (const [index, block] of blocks.entries()) {
    const start = starts[index] ?? 0;
    if (start + block.node.nodeSize <= range.from || start >= range.to) continue;
    if (block.runs === null) return null;
    for (const run of runsOfBlocks(text.letters, index, index + 1)) {
      const from = Math.max(range.from, run.pos);
      const length = Math.min(range.to, run.pos + run.length) - from;
      if (length <= 0) continue;
      const clock = run.clock + from - run.pos;
      const last = runs.at(-1);
      if (last?.client === run.client && last.clock + last.length === clock) last.length += length;
      else runs.push({ client: run.client, clock, length });
    }
  }
  if (runs.length === 0) return null;
  const half = MAX_ANCHOR_RUNS / 2;
  const kept =
    runs.length <= MAX_ANCHOR_RUNS ? runs : [...runs.slice(0, half), ...runs.slice(-half)];
  return kept.flatMap(({ client, clock, length }) => [client, clock, length]);
}

/** Where a thread is. Every device with the same content and comments gives the same answer. */
export function placeThread(
  state: EditorState,
  thread: Pick<Thread, 'anchor' | 'quoteLength'>,
): Placement {
  const text = documentText(state);
  if (text === null) return DETACHED;
  return placeLetters(text, thread, text.moves.follow(lettersOf(thread.anchor)));
}

/** As `placeThread`, when its letters have been followed through the record already. */
export function placeLetters(
  { content, letters }: Pick<DocumentText, 'content' | 'letters'>,
  thread: Pick<Thread, 'anchor' | 'quoteLength'>,
  traced: TracedLetters,
): Placement {
  for (const { client, clock, length } of lettersOf(thread.anchor)) {
    if (Y.getState(content.store, client) < clock + length) return WAITING;
  }
  const found = findLetters(letters, blocksWith(content, letters, traced), traced);
  const best = bestGroup(found, 2 * thread.quoteLength + 200);
  return best === null ? DETACHED : { status: 'placed', from: best.from, to: best.to };
}

/** Letters of the phrase in a row in the document. */
type Found = {
  /** The place in the phrase of the first, and in the document's letters. */
  rank: number;
  index: number;
  length: number;
  from: number;
};

/** The top-level blocks that hold any of these letters, in order. */
function blocksWith(content: Y.Doc, letters: DocumentLetters, traced: TracedLetters): number[] {
  const places = placesOf(letters);
  const held = new Set<number>();
  for (const [client, runs] of traced) {
    const structs = content.store.clients.get(client);
    if (structs === undefined) continue;
    const received = Y.getState(content.store, client);
    for (const { clock, length } of runs) {
      if (clock >= received) continue;
      for (let index = Y.findIndexSS(structs, clock); index < structs.length; index++) {
        const item = structs[index];
        if (item === undefined || item.id.clock >= clock + length) break;
        if (!(item instanceof Y.Item) || item.deleted) continue;
        if (!(item.content instanceof Y.ContentString)) continue;
        const place = blockOf(item, places);
        if (place !== null) held.add(place);
      }
    }
  }
  return [...held].sort((a, b) => a - b);
}

type Places = ReadonlyMap<unknown, number>;
const placesRead = new WeakMap<DocumentLetters, Places>();

/** Which block each top-level Yjs type is. */
function placesOf(letters: DocumentLetters): Places {
  let places = placesRead.get(letters);
  if (places === undefined) {
    places = new Map(letters.blocks.map(({ type }, index) => [type, index]));
    placesRead.set(letters, places);
  }
  return places;
}

function blockOf(item: Y.Item, places: Places): number | null {
  for (let at: Y.Item | null = item; at !== null;) {
    const place = places.get(at.parent);
    if (place !== undefined) return place;
    at = at.parent instanceof Y.AbstractType ? at.parent._item : null;
  }
  return null;
}

/** The letters of the phrase in these blocks, in document order. */
function findLetters(
  letters: DocumentLetters,
  blocks: readonly number[],
  traced: TracedLetters,
): Found[] {
  const found: Found[] = [];
  for (const block of blocks) {
    let index = letters.lettersBefore[block] ?? 0;
    for (const run of runsOfBlocks(letters, block, block + 1)) {
      const same = traced.get(run.client) ?? [];
      const end = run.clock + run.length;
      for (let at = Math.max(0, countBefore(same, run.clock + 1) - 1); at < same.length; at++) {
        const part = same[at];
        if (part === undefined || part.clock >= end) break;
        const clock = Math.max(run.clock, part.clock);
        const length = Math.min(end, part.clock + part.length) - clock;
        if (length <= 0) continue;
        const skipped = clock - run.clock;
        found.push({
          rank: part.rank + clock - part.clock,
          index: index + skipped,
          length,
          from: run.pos + skipped,
        });
      }
      index += run.length;
    }
  }
  return found;
}

/** Letters that could be the phrase. `start` is its place in the document's letters. */
type Group = Range & { start: number; lastRank: number; letters: number };

/**
 * The most complete copy of the phrase, or the first of equals: edits made at the same time can
 * leave more than one. A copy's letters are in the phrase's own order, and it is no longer than
 * `limit` with what was typed between them.
 */
function bestGroup(found: readonly Found[], limit: number): Group | null {
  let best: Group | null = null;
  let group: Group | null = null;
  for (const { rank, index, length, from } of found) {
    if (group === null || rank <= group.lastRank || index + length - group.start > limit) {
      group = { from, to: from, start: index, lastRank: -1, letters: 0 };
    }
    group = {
      ...group,
      to: from + length,
      lastRank: rank + length - 1,
      letters: group.letters + length,
    };
    if (best === null || group.letters > best.letters) best = group;
  }
  return best;
}
