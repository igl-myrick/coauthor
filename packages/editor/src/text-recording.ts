// Writes down where this editor's edits move text (docs/adr/0006; comments design, "Where a
// highlight is"). In every editor, with comments or without: text whose move nobody recorded is
// lost to every comment on it.

import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { StepMap } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { ySyncPluginKey, yUndoPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import {
  readLetters,
  runsOfBlocks,
  type DocumentLetters,
  type PlacedRun,
} from './document-letters';
import { recordMoves, TextMoves, type LetterRun, type Move } from './text-moves';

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
  /** This device's next Yjs clock when the view last looked: letters from before are older. */
  private clock = 0;

  constructor(view: EditorView) {
    this.bound = contentOf(view.state);
    const state = recordingKey.getState(view.state);
    this.seen = state?.changes ?? null;
    if (this.bound === null || state === undefined) return;
    this.moves = new TextMoves(this.bound.doc);
    state.shared.moves = this.moves;
    state.shared.letters = readLetters(view.state.doc, this.bound.fragment);
    this.bound.doc.on('afterTransaction', this.onContent);
    this.clock = ownClock(this.bound.doc);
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
    const { doc, fragment } = this.bound;
    let after = readLetters(view.state.doc, fragment, before);
    // Someone else's edit is for them to record, and an undo is recorded from the Y.Doc.
    if (!transactions.some(isFromContent)) {
      const kept = keptLetters(before, after, transactions);
      // First, so that a letter the binding kept in the wrong place is deleted by now, and what
      // the edit kept is recorded as moved to where it is.
      if (
        retype(
          view.state,
          keptByBinding(after, kept, doc.clientID, this.clock),
          doc.clientID,
          this.clock,
        )
      ) {
        after = readLetters(view.state.doc, fragment, before);
      }
      const now = runsOfBlocks(after, after.sameBefore, after.blocks.length - after.sameAfter);
      recordMoves(
        doc,
        movesByPlace(kept, now).flatMap((move) => ofDeleted(doc, move)),
      );
    }
    state.shared.letters = after;
    this.clock = ownClock(doc);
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

/**
 * Who changed the document in `transaction` (4.10f): this person's own edit, their undo or redo,
 * or others' edits arriving; null when it didn't change. `state` is the editor's while the
 * transaction is handled, when the undo manager still says which way it is going.
 */
export function editOrigin(
  transaction: Transaction,
  state: EditorState,
): 'own' | 'undo' | 'redo' | 'others' | null {
  if (!transaction.docChanged) return null;
  const synced = transaction.getMeta(ySyncPluginKey) as
    { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean } | undefined;
  if (synced?.isChangeOrigin !== true) return 'own';
  if (synced.isUndoRedoOperation !== true) return 'others';
  const undo = yUndoPluginKey.getState(state) as { undoManager?: Y.UndoManager } | undefined;
  return undo?.undoManager?.redoing === true ? 'redo' : 'undo';
}

/**
 * Runs `done` once the content doc's current change is over, or now when none is under way. Undo
 * and redo bring text back as new letters, and which old ones they are is recorded only after the
 * editor shows them: until then a thread on that text looks detached. Gives a way to cancel.
 */
export function onceRecorded(state: EditorState, done: () => void): () => void {
  const content = contentOf(state)?.doc;
  // Yjs has closed the transaction by the time it tells the editor, but is not done with it.
  if (content === undefined || content._transactionCleanups.length === 0) {
    done();
    return () => undefined;
  }
  // Not `once`, which wraps the callback so that `off` can't find it.
  const cancel = () => {
    content.off('afterAllTransactions', finish);
  };
  const finish = () => {
    cancel();
    done();
  };
  content.on('afterAllTransactions', finish);
  return cancel;
}

function isFromContent(transaction: Transaction): boolean {
  const synced = transaction.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined;
  return synced?.isChangeOrigin === true;
}

/** Where the letters that these edits kept in the document are now. */
function keptLetters(
  before: DocumentLetters,
  after: DocumentLetters,
  transactions: readonly Transaction[],
): PlacedRun[] {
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
  return kept;
}

function ownClock(doc: Y.Doc): number {
  return Y.getState(doc.store, doc.clientID);
}

/**
 * Letters already in the document before the edit, at places where the edit put new text. The
 * binding saves typing over a phrase by keeping the letters the new text shares at either end
 * ("brave new" to "bold" keeps the "b"), so a comment on the phrase would stay on them.
 */
function keptByBinding(
  after: DocumentLetters,
  kept: readonly PlacedRun[],
  ownClient: number,
  clockBefore: number,
): LetterRun[] {
  const { sameBefore, sameAfter } = after;
  const typedOver: LetterRun[] = [];
  const isOld = (client: number, clock: number) => client !== ownClient || clock < clockBefore;
  let index = 0;
  for (const run of runsOfBlocks(after, sameBefore, after.blocks.length - sameAfter)) {
    for (let done = 0; done < run.length; done++) {
      const pos = run.pos + done;
      while ((kept[index]?.pos ?? Infinity) + (kept[index]?.length ?? 0) <= pos) index += 1;
      const covering = kept[index];
      const clock = run.clock + done;
      // A letter ProseMirror kept is left, unless the binding put another old letter there: its
      // diff runs over the whole text, so typing "brave" over "brave new" keeps the space after
      // "brave" where ProseMirror kept the one before "world".
      if (
        covering !== undefined &&
        covering.pos <= pos &&
        covering.client === run.client &&
        covering.clock + (pos - covering.pos) === clock
      ) {
        continue;
      }
      if (!isOld(run.client, clock)) continue;
      const last = typedOver.at(-1);
      if (last?.client === run.client && last.clock + last.length === clock) last.length += 1;
      else typedOver.push({ client: run.client, clock, length: 1 });
    }
  }
  return typedOver;
}

/**
 * Types again what the edit wrote where it kept these letters: the letters, with the letters this
 * device just typed beside them, with the same formatting. The binding saves typing over a phrase
 * by keeping letters, so this deletes the stretch and types it after the deleted letters, as the
 * binding's own delete-then-insert does: the edit then merges with others' like a plain replace.
 * With the binding's origin and its `addToHistory`, so it is part of the edit's undo step, or of
 * none as the edit is; inside its mutex, since its document already shows this text.
 */
function retype(
  state: EditorState,
  runs: readonly LetterRun[],
  ownClient: number,
  clockBefore: number,
): boolean {
  if (runs.length === 0) return false;
  const sync = ySyncPluginKey.getState(state) as
    | { doc?: Y.Doc; addToHistory?: boolean; binding?: { mux: (run: () => void) => void } }
    | undefined;
  const { doc, binding, addToHistory = true } = sync ?? {};
  if (doc === undefined || binding === undefined) return false;
  const isNew = (client: number, clock: number) => client === ownClient && clock >= clockBefore;
  binding.mux(() => {
    doc.transact((transaction) => {
      transaction.meta.set('addToHistory', addToHistory);
      for (const [text, pieces] of piecesByText(doc, runs)) retypeIn(text, pieces, isNew);
    }, ySyncPluginKey);
  });
  return true;
}

/** The letters' items, or parts of them, by the text that holds them. */
function piecesByText(
  doc: Y.Doc,
  runs: readonly LetterRun[],
): Map<Y.Text, Map<Y.Item, { offset: number; length: number }>> {
  const texts = new Map<Y.Text, Map<Y.Item, { offset: number; length: number }>>();
  for (const { client, clock, length } of runs) {
    const structs = doc.store.clients.get(client) ?? [];
    for (let index = Y.findIndexSS(structs, clock); index < structs.length; index++) {
      const item = structs[index];
      if (item === undefined || item.id.clock >= clock + length) break;
      if (!(item instanceof Y.Item) || item.deleted || !(item.parent instanceof Y.Text)) continue;
      if (!(item.content instanceof Y.ContentString)) continue;
      const from = Math.max(clock, item.id.clock);
      const to = Math.min(clock + length, item.id.clock + item.length);
      const pieces =
        texts.get(item.parent) ?? new Map<Y.Item, { offset: number; length: number }>();
      pieces.set(item, { offset: from - item.id.clock, length: to - from });
      texts.set(item.parent, pieces);
    }
  }
  return texts;
}

type Segment = { text: string; attributes: Record<string, unknown> };
type Region = {
  index: number;
  length: number;
  segments: Segment[];
  keeps: boolean;
  before: Set<string>;
};

/**
 * Types again, in one text, each stretch of letters next to each other that are these pieces or
 * new, if it holds a piece. One pass finds the stretches and their formatting; the last is typed
 * first, so the places of those before it stay as they were.
 */
function retypeIn(
  text: Y.Text,
  pieces: ReadonlyMap<Y.Item, { offset: number; length: number }>,
  isNew: (client: number, clock: number) => boolean,
) {
  const regions: Region[] = [];
  const attributes = new Map<string, unknown>();
  let open: Region | null = null;
  let index = 0;
  const close = () => {
    if (open?.keeps === true) regions.push(open);
    open = null;
  };
  const add = (letters: string, kept: boolean) => {
    const here = Object.fromEntries(attributes);
    // Any letter left out has closed the stretch before, so an open one ends just here.
    open ??= { index, length: 0, segments: [], keeps: false, before: new Set(attributes.keys()) };
    const last = open.segments.at(-1);
    if (last !== undefined && sameAttributes(last.attributes, here)) last.text += letters;
    else open.segments.push({ text: letters, attributes: here });
    open.length += letters.length;
    open.keeps ||= kept;
  };
  for (let item = text._start; item !== null; item = item.right) {
    if (item.deleted) continue;
    if (item.content instanceof Y.ContentFormat) {
      const { key, value } = item.content;
      if (value === null) attributes.delete(key);
      else attributes.set(key, value);
      continue;
    }
    if (item.content instanceof Y.ContentString) {
      const str = item.content.str;
      const piece = pieces.get(item);
      // Letter by letter: Yjs joins one device's letters typed one after another into one item.
      for (let at = 0; at < item.length; at++) {
        const kept = piece !== undefined && at >= piece.offset && at < piece.offset + piece.length;
        if (kept || isNew(item.id.client, item.id.clock + at)) add(str.charAt(at), kept);
        else close();
        index += 1;
      }
      continue;
    }
    close();
    if (item.countable) index += item.length;
  }
  close();
  for (let at = regions.length - 1; at >= 0; at--) {
    const region = regions[at];
    if (region === undefined) continue;
    // Formatting a segment hasn't is unset, or the insert would take on what is before it.
    const keys = new Set(region.before);
    for (const { attributes: those } of region.segments) for (const key in those) keys.add(key);
    text.applyDelta([
      ...(region.index > 0 ? [{ retain: region.index }] : []),
      { delete: region.length },
      ...region.segments.map(({ text: letters, attributes: those }) => ({
        insert: letters,
        attributes: Object.fromEntries([...keys].map((key) => [key, those[key] ?? null])),
      })),
    ]);
  }
}

function sameAttributes(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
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
