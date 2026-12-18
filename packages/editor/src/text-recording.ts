// Writes down where this editor's edits move text (docs/adr/0006; comments design, "Where a
// highlight is"). In every editor, with comments or without: text whose move nobody recorded is
// lost to every comment on it.

import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { StepMap } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import {
  readLetters,
  runsOfBlocks,
  type DocumentLetters,
  type PlacedRun,
} from './document-letters';
import { recordMoves, TextMoves, type Move } from './text-moves';

/** What an editor knows about its document's text, for placing comments. */
export type DocumentText = {
  content: Y.Doc;
  letters: DocumentLetters;
  moves: TextMoves;
};

type Change = { transaction: Transaction; earlier: Change | null };
type RecordingState = {
  /** The transactions since the view last looked, newest first. */
  changes: Change | null;
  /** Filled in by the view. */
  readonly shared: { letters: DocumentLetters | null; moves: TextMoves | null };
};

const recordingKey = new PluginKey<RecordingState>('textRecording');

/** The text of an editor's document, or null when it isn't bound to a content doc. */
export function documentText(state: EditorState): DocumentText | null {
  const bound = contentOf(state);
  if (bound === null) return null;
  const { letters, moves } = recordingKey.getState(state)?.shared ?? {};
  return {
    content: bound.doc,
    // The view's are for its own document, which `state` may not be.
    letters: letters?.doc === state.doc ? letters : readLetters(state.doc, bound.fragment),
    moves: moves ?? readMoves(bound.doc),
  };
}

/** The record as it is now, for an editor that has no view to keep it up to date. */
function readMoves(content: Y.Doc): TextMoves {
  const moves = new TextMoves(content);
  moves.destroy();
  return moves;
}

export const TextRecording = Extension.create({
  name: 'textRecording',
  // After the binding (1000), whose writes it reads, and before what reads it (100).
  priority: 900,

  addProseMirrorPlugins() {
    return [
      new Plugin<RecordingState>({
        key: recordingKey,
        state: {
          init: () => ({ changes: null, shared: { letters: null, moves: null } }),
          apply: (transaction, { changes, shared }) =>
            transaction.docChanged
              ? { changes: { transaction, earlier: changes }, shared }
              : { changes, shared },
        },
        view: (view) => new Recorder(view),
      }),
    ];
  },
});

/** A view, since the binding writes an edit to the Y.Doc in its own view's update, before this. */
class Recorder {
  private readonly bound: ReturnType<typeof contentOf>;
  private readonly moves: TextMoves | null = null;
  private seen: Change | null;

  constructor(view: EditorView) {
    this.bound = contentOf(view.state);
    const state = recordingKey.getState(view.state);
    this.seen = state?.changes ?? null;
    if (this.bound === null || state === undefined) return;
    this.moves = new TextMoves(this.bound.doc);
    state.shared.moves = this.moves;
    state.shared.letters = readLetters(view.state.doc, this.bound.fragment);
    this.bound.doc.on('afterTransaction', this.onContent);
  }

  update(view: EditorView): void {
    const state = recordingKey.getState(view.state);
    if (this.bound === null || state?.shared.letters == null) return;
    if (state.changes === this.seen) return;
    const transactions: Transaction[] = [];
    for (let change = state.changes; change !== null && change !== this.seen;) {
      transactions.unshift(change.transaction);
      change = change.earlier;
    }
    this.seen = state.changes;
    // Everything older was recorded, so it needn't be kept.
    if (this.seen !== null) this.seen.earlier = null;

    const before = state.shared.letters;
    const after = readLetters(view.state.doc, this.bound.fragment, before);
    state.shared.letters = after;
    // Someone else's edit is for them to record, and an undo is recorded from the Y.Doc.
    if (transactions.some(isFromContent)) return;
    const { doc } = this.bound;
    const moves = movesBetween(before, after, transactions);
    recordMoves(
      doc,
      moves.flatMap((move) => ofDeleted(doc, move)),
    );
  }

  destroy(): void {
    this.bound?.doc.off('afterTransaction', this.onContent);
    this.moves?.destroy();
  }

  private readonly onContent = (transaction: Y.Transaction): void => {
    if (this.bound === null) return;
    recordMoves(this.bound.doc, [...undoneMoves(transaction), ...mergedMoves(transaction)]);
  };
}

function contentOf(state: EditorState): { doc: Y.Doc; fragment: Y.XmlFragment } | null {
  const sync = ySyncPluginKey.getState(state) as { doc?: Y.Doc; type?: Y.XmlFragment } | undefined;
  return sync?.doc === undefined || sync.type === undefined
    ? null
    : { doc: sync.doc, fragment: sync.type };
}

function isFromContent(transaction: Transaction): boolean {
  const synced = transaction.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined;
  return synced?.isChangeOrigin === true;
}

/** The letters that these edits kept in the document and that have another Yjs ID since. */
function movesBetween(
  before: DocumentLetters,
  after: DocumentLetters,
  transactions: readonly Transaction[],
): Move[] {
  const { sameBefore, sameAfter } = after;
  let kept = runsOfBlocks(before, sameBefore, before.blocks.length - sameAfter);
  // Some commands take blocks out and put the same ones back elsewhere, as Tab after a list does.
  const taken: TakenText = new Map();
  for (const { docs, doc, mapping } of transactions) {
    for (const [step, map] of mapping.maps.entries()) {
      kept = keptThrough(kept, map, docs[step], taken);
      if (taken.size === 0) continue;
      const returned = putBack(docs[step + 1] ?? doc, map, taken);
      if (returned.length > 0) kept = [...kept, ...returned].sort((a, b) => a.pos - b.pos);
    }
  }
  return movesByPlace(kept, runsOfBlocks(after, sameBefore, after.blocks.length - sameAfter));
}

/** The moves that turn letters into those now at the same places. */
function movesByPlace(kept: readonly PlacedRun[], now: readonly PlacedRun[]): Move[] {
  const moves: Move[] = [];
  let index = 0;
  for (const run of kept) {
    let done = 0;
    while (done < run.length) {
      const at = now[index];
      if (at === undefined) return moves;
      const pos = run.pos + done;
      if (at.pos + at.length <= pos) {
        index += 1;
        continue;
      }
      if (at.pos > pos) {
        done += at.pos - pos;
        continue;
      }
      const skipped = pos - at.pos;
      const length = Math.min(run.length - done, at.length - skipped);
      addMove(moves, [run.client, run.clock + done, at.client, at.clock + skipped, length]);
      done += length;
    }
  }
  return moves;
}

/**
 * The parts of a move whose letters were deleted. The rest are still in the document, beside
 * letters like them that Yjs took for them: nothing needs to lead to those.
 */
function ofDeleted(content: Y.Doc, [client, clock, toClient, toClock, length]: Move): Move[] {
  const parts: Move[] = [];
  const structs = content.store.clients.get(client) ?? [];
  for (let index = Y.findIndexSS(structs, clock); index < structs.length; index++) {
    const item = structs[index];
    if (item === undefined || item.id.clock >= clock + length) break;
    if (!item.deleted) continue;
    const from = Math.max(clock, item.id.clock);
    const to = Math.min(clock + length, item.id.clock + item.length);
    addMove(parts, [client, from, toClient, toClock + from - clock, to - from]);
  }
  return parts;
}

/** The letters of each text node that an edit took out, by their place in that node. */
type TakenText = Map<ProseMirrorNode, PlacedRun[]>;

/**
 * Where letters are after a step, without those it deleted, which go to `taken`. Text typed
 * before a letter moves it.
 */
function keptThrough(
  runs: readonly PlacedRun[],
  map: StepMap,
  before: ProseMirrorNode | undefined,
  taken: TakenText,
): PlacedRun[] {
  const ranges: { from: number; to: number; newTo: number }[] = [];
  map.forEach((from, to, _, newTo) => ranges.push({ from, to, newTo }));
  if (ranges.length === 0) return [...runs];

  const kept: PlacedRun[] = [];
  let index = 0;
  let shift = 0;
  for (const run of runs) {
    let done = 0;
    while (done < run.length) {
      const pos = run.pos + done;
      const range = ranges[index];
      if (range !== undefined && range.to <= pos) {
        shift = range.newTo - range.to;
        index += 1;
        continue;
      }
      if (range !== undefined && range.from <= pos) {
        const length = Math.min(run.length - done, range.to - pos);
        if (before !== undefined) {
          takeFrom(before, { ...run, clock: run.clock + done, length, pos }, taken);
        }
        done += length;
        continue;
      }
      const length = Math.min(run.length - done, (range?.from ?? Infinity) - pos);
      kept.push({ client: run.client, clock: run.clock + done, length, pos: pos + shift });
      done += length;
    }
  }
  return kept;
}

function takeFrom(doc: ProseMirrorNode, run: PlacedRun, taken: TakenText): void {
  let done = 0;
  while (done < run.length) {
    const $pos = doc.resolve(run.pos + done);
    const node = $pos.parent.maybeChild($pos.index());
    if (node?.isText !== true) return;
    const length = Math.min(run.length - done, node.nodeSize - $pos.textOffset);
    const runs = taken.get(node) ?? [];
    runs.push({ client: run.client, clock: run.clock + done, length, pos: $pos.textOffset });
    taken.set(node, runs);
    done += length;
  }
}

/**
 * The taken letters that a step put back, where they are now. Only the very same text node
 * counts: one that merely reads the same was typed or pasted.
 */
function putBack(after: ProseMirrorNode, map: StepMap, taken: TakenText): PlacedRun[] {
  const returned: PlacedRun[] = [];
  map.forEach((_, __, from, to) => {
    if (from === to) return;
    after.nodesBetween(from, to, (node, pos) => {
      const runs = taken.get(node);
      if (runs === undefined) return;
      taken.delete(node);
      for (const run of runs) returned.push({ ...run, pos: pos + run.pos });
    });
  });
  return returned;
}

/**
 * When two people start typing in the same empty line, each has made its text, and the binding
 * joins them on the device that made the second: it adds a copy of that to the first, then
 * deletes it, both in transactions of their own.
 */
function mergedMoves({ local, origin, deleteSet, doc }: Y.Transaction): Move[] {
  if (!local || (origin as unknown) !== null) return [];
  const moves: Move[] = [];
  for (const [client, ranges] of deleteSet.clients) {
    const structs = doc.store.clients.get(client) ?? [];
    for (const { clock, len } of ranges) {
      for (let index = Y.findIndexSS(structs, clock); index < structs.length; index++) {
        const item = structs[index];
        if (item === undefined || item.id.clock >= clock + len) break;
        if (!(item instanceof Y.Item)) continue;
        const from = textOf(item);
        const to = textOf(item.left);
        if (from === null || to === null) continue;
        // Not those deleted earlier, which undo may still keep.
        const gone = lettersIn(from, ({ id }) => Y.isDeleted(deleteSet, id));
        const there = lettersIn(to, ({ deleted }) => !deleted);
        if (!there.text.endsWith(gone.text)) continue;
        const start = there.text.length - gone.text.length;
        const copied = gone.runs.map((run) => ({ ...run, pos: start + run.pos }));
        // One at a time: spreading a long list into push overflows the stack.
        for (const move of movesByPlace(copied, there.runs)) moves.push(move);
      }
    }
  }
  return moves;
}

function textOf(item: Y.Item | null): Y.Text | null {
  const content = item?.content;
  return content instanceof Y.ContentType && content.type instanceof Y.Text ? content.type : null;
}

/** A text's letters that `isIn` accepts, each with its place among them. */
function lettersIn(type: Y.Text, isIn: (item: Y.Item) => boolean) {
  const runs: PlacedRun[] = [];
  let text = '';
  for (let item = type._start; item !== null; item = item.right) {
    if (!(item.content instanceof Y.ContentString) || !isIn(item)) continue;
    runs.push({
      client: item.id.client,
      clock: item.id.clock,
      length: item.length,
      pos: text.length,
    });
    text += item.content.str;
  }
  return { text, runs };
}

/** Undo and redo bring deleted text back as new text; Yjs notes which, on this device only. */
function undoneMoves(transaction: Y.Transaction): Move[] {
  const { doc, beforeState } = transaction;
  const origin: unknown = transaction.origin;
  if (!(origin instanceof Y.UndoManager) || origin.currStackItem === null) return [];
  const moves: Move[] = [];
  for (const [client, ranges] of origin.currStackItem.deletions.clients) {
    const structs = doc.store.clients.get(client) ?? [];
    for (const { clock, len } of ranges) {
      for (let index = Y.findIndexSS(structs, clock); index < structs.length; index++) {
        const item = structs[index];
        if (item === undefined || item.id.clock >= clock + len) break;
        if (!(item instanceof Y.Item) || item.redone === null) continue;
        const { client: toClient, clock: toClock } = item.redone;
        // One brought back by an earlier undo was recorded then.
        if (toClock < (beforeState.get(toClient) ?? 0)) continue;
        const copy = Y.getItem(doc.store, Y.createID(toClient, toClock));
        if (!(copy instanceof Y.Item) || !(copy.content instanceof Y.ContentString)) continue;
        addMove(moves, [client, item.id.clock, toClient, toClock, item.length]);
      }
    }
  }
  return moves;
}

/** Adds a move, to the last one when it goes on from there. */
function addMove(moves: Move[], move: Move): void {
  const [fromClient, fromClock, toClient, toClock, length] = move;
  if (fromClient === toClient && fromClock === toClock) return;
  const last = moves.at(-1);
  if (
    last !== undefined &&
    last[0] === fromClient &&
    last[1] + last[4] === fromClock &&
    last[2] === toClient &&
    last[3] + last[4] === toClock
  ) {
    last[4] += length;
  } else {
    moves.push(move);
  }
}
