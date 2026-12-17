// Where a comment thread is in the open document (comments design, "Where a highlight is"):
// an anchor's range and back, and following a range from one document to the next.

import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
  type ProsemirrorBinding,
} from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import type { Anchor, Thread } from './comment-threads';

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

/**
 * An anchor for a range that starts and ends with a character (`textRange`). Null unless it
 * resolves, as everyone else will resolve it, to exactly that range.
 */
export function anchorFor(state: EditorState, range: Range): Anchor | null {
  // The start names its first character and the end its last, so neither grows with text typed
  // just outside.
  const from = encode(state, range.from, 0);
  const to = encode(state, range.to, -1);
  if (from === null || to === null) return null;
  const anchor = { from, to };
  const place = resolveAnchor(state, anchor);
  return place.status === 'placed' && place.from === range.from && place.to === range.to
    ? anchor
    : null;
}

/**
 * Where an anchor is, as every device resolves it. With `undone`, also follows text this device
 * deleted and then brought back with undo, which only it can.
 */
export function resolveAnchor(state: EditorState, anchor: Anchor, undone = false): Placement {
  const from = resolve(state, anchor.from, undone);
  const to = resolve(state, anchor.to, undone);
  if (from === 'waiting' || to === 'waiting') return WAITING;
  if (from === null || to === null || from >= to) return DETACHED;
  // Between the ends there may be only the gap between two blocks.
  const range = textRange(state.doc, { from, to });
  return range === null ? DETACHED : { status: 'placed', ...range };
}

/** Whether an anchor's own first and last characters are there, following undone deletions. */
export function hasItsEnds(state: EditorState, anchor: Anchor): boolean {
  const bound = binding(state);
  if (bound === null) return false;
  return [anchor.from, anchor.to].every((encoded) => {
    let id = Y.decodeRelativePosition(encoded).item;
    while (id !== null) {
      if (Y.getState(bound.doc.store, id.client) <= id.clock) return false;
      const item = Y.getItem(bound.doc.store, id);
      if (!(item instanceof Y.Item)) return false;
      if (item.redone === null) return !item.deleted;
      id = Y.createID(item.redone.client, item.redone.clock + id.clock - item.id.clock);
    }
    return false;
  });
}

/**
 * Where a thread is. One whose range has grown far past the text it was about is detached:
 * concurrent edits can leave its ends far apart.
 */
export function placeThread(
  state: EditorState,
  thread: Pick<Thread, 'anchor' | 'quoteLength'>,
): Placement {
  const place = resolveAnchor(state, thread.anchor);
  if (place.status !== 'placed') return place;
  const limit = 2 * thread.quoteLength + 200;
  return quoteOf(state.doc, place).length > limit ? DETACHED : place;
}

/**
 * Where the text in `range` of `before` is in `after`, comparing only their characters, not how
 * they are split into blocks. Null when that can't be told: it never guesses.
 */
export function followText(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  range: Range,
): Range | null {
  const old = characters(before);
  const now = characters(after);
  const shortest = Math.min(old.text.length, now.text.length);
  let start = 0;
  while (start < shortest && old.text[start] === now.text[start]) start += 1;
  let end = 0;
  while (
    end < shortest - start &&
    old.text[old.text.length - 1 - end] === now.text[now.text.length - 1 - end]
  ) {
    end += 1;
  }

  const first = old.positions.findIndex((position) => position >= range.from);
  const last = old.positions.findLastIndex((position) => position < range.to);
  if (first === -1 || last < first) return null;
  /** Where a character is now: known in the common start and end, not in between. */
  const moved = (index: number): number | undefined => {
    if (index < start) return now.positions[index];
    if (index < old.text.length - end) return undefined;
    return now.positions[index + now.text.length - old.text.length];
  };
  const from = moved(first);
  const to = moved(last);
  return from === undefined || to === undefined || from > to ? null : { from, to: to + 1 };
}

/** The content doc an editor is bound to, and how its nodes map to the document's. */
function binding(state: EditorState): ProsemirrorBinding | null {
  const sync = ySyncPluginKey.getState(state) as { binding?: ProsemirrorBinding } | undefined;
  return sync?.binding ?? null;
}

function encode(state: EditorState, position: number, assoc: number): Uint8Array | null {
  const bound = binding(state);
  if (bound === null) return null;
  const relative = absolutePositionToRelativePosition(position, bound.type, bound.mapping);
  const place = Y.createAbsolutePositionFromRelativePosition(relative, bound.doc);
  if (!(place?.type instanceof Y.XmlText)) return null;
  return Y.encodeRelativePosition(
    Y.createRelativePositionFromTypeIndex(place.type, place.index, assoc),
  );
}

function resolve(
  state: EditorState,
  encoded: Uint8Array,
  undone: boolean,
): number | 'waiting' | null {
  const bound = binding(state);
  if (bound === null) return null;
  const { item, ...rest } = Y.decodeRelativePosition(encoded);
  if (item === null) return null;
  if (Y.getState(bound.doc.store, item.client) <= item.clock) return 'waiting';
  const place = Y.createAbsolutePositionFromRelativePosition({ item, ...rest }, bound.doc, undone);
  if (!(place?.type instanceof Y.XmlText)) return null;
  let parent = place.type._item;
  while (parent !== null) {
    if (parent.deleted) return null;
    parent = (parent.parent as Y.AbstractType<unknown>)._item;
  }
  // From where it is now, since this helper always follows this device's undone deletions.
  return relativePositionToAbsolutePosition(
    bound.doc,
    bound.type,
    Y.createRelativePositionFromTypeIndex(place.type, place.index),
    bound.mapping,
  );
}

/** A document as a string, with each character's position; a leaf that isn't text is one. */
function characters(doc: ProseMirrorNode): { text: string; positions: number[] } {
  let text = '';
  const positions: number[] = [];
  doc.descendants((node, position) => {
    if (!node.isLeaf) return;
    const value = node.text ?? '￼';
    for (let index = 0; index < value.length; index++) positions.push(position + index);
    text += value;
  });
  return { text, positions };
}
