// Keeps comment threads on their text (comments design, "Repair"). The Yjs binding saves many
// edits, Enter included, by deleting text and writing a copy, which leaves an anchor on the
// deleted text. So this follows each thread's range through every change, and when its stored
// anchor no longer gives that range, writes a new one.

import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { Mapping } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import {
  anchorFor,
  followText,
  hasItsEnds,
  placeThread,
  quoteOf,
  resolveAnchor,
  textRange,
  type Placement,
  type Range,
} from './comment-anchors';
import {
  readThreads,
  replaceAnchor,
  threadsMap,
  type Anchor,
  type Thread,
} from './comment-threads';

export type CommentTrackingOptions = {
  /** The comments doc whose threads are tracked. */
  comments: Y.Doc;
  /** Asked before each repair: whether this person may write comments now. */
  mayRepair: () => boolean;
};

/** One change to the document since the threads were last placed. */
type Step = {
  before: ProseMirrorNode;
  after: ProseMirrorNode;
  /** For this editor's own edit. The binding replaces everything, so its mapping says nothing. */
  mapping: Mapping | null;
  undo: boolean;
};

type Placements = ReadonlyMap<string, Placement>;

type TrackingState = {
  /** Where each thread is now. */
  placements: Placements;
  /** Where each was before `steps`. */
  settled: Placements;
  steps: readonly Step[];
};

/** How many earlier anchors are kept for each thread, for undo. */
const KEPT_ANCHORS = 50;

const NONE: Placements = new Map();
const trackingKey = new PluginKey<TrackingState>('commentTracking');
/** The origin of a repair's transaction. */
const REPAIR = Symbol('comment anchor repair');

/** Where each thread is, by ID; empty without tracking. The same map while nothing moves. */
export function threadPlacements(state: EditorState): Placements {
  return trackingKey.getState(state)?.placements ?? NONE;
}

export const CommentTracking = Extension.create<CommentTrackingOptions>({
  name: 'commentTracking',

  addProseMirrorPlugins() {
    const { options } = this;
    return [
      new Plugin<TrackingState>({
        key: trackingKey,
        state: {
          init: () => ({ placements: NONE, settled: NONE, steps: [] }),
          apply(transaction, tracked) {
            const placed = transaction.getMeta(trackingKey) as Placements | undefined;
            if (placed !== undefined) return { placements: placed, settled: placed, steps: [] };
            if (!transaction.docChanged || tracked.settled.size === 0) return tracked;
            const synced = transaction.getMeta(ySyncPluginKey) as
              { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean } | undefined;
            const step: Step = {
              before: transaction.before,
              after: transaction.doc,
              mapping: synced?.isChangeOrigin === true ? null : transaction.mapping,
              undo: synced?.isUndoRedoOperation === true,
            };
            return {
              // Inside the new document until the view settles, right after this.
              placements: mapPlacements(tracked.placements, transaction.mapping),
              settled: tracked.settled,
              steps: [...tracked.steps, step],
            };
          },
        },
        view: (view) => new Tracker(view, options),
      }),
    ];
  },
});

/** Places the threads after each change. A view, since the binding writes an edit to the Y.Doc
 * in its own view's update, which runs before this one's. */
class Tracker {
  private threads: Thread[] | null = null;
  private readonly content: Y.Doc | undefined;
  /**
   * Anchors each thread has had here, for undo: those replaced, and those for what was left of a
   * phrase that lost an end. When undo brings text back, only one of these may name it.
   */
  private readonly earlier = new Map<string, Anchor[]>();

  constructor(
    private readonly view: EditorView,
    private readonly options: CommentTrackingOptions,
  ) {
    this.content = (ySyncPluginKey.getState(view.state) as { doc?: Y.Doc } | undefined)?.doc;
    threadsMap(options.comments).observeDeep(this.onComments);
    this.content?.on('afterTransaction', this.onContent);
    this.settle();
  }

  update(_: EditorView, previous: EditorState): void {
    if (this.view.state.doc !== previous.doc) this.settle();
  }

  destroy(): void {
    threadsMap(this.options.comments).unobserveDeep(this.onComments);
    this.content?.off('afterTransaction', this.onContent);
  }

  private readonly onComments = (_: unknown, transaction: Y.Transaction): void => {
    this.threads = null;
    if (transaction.origin !== REPAIR) this.settle();
  };

  /** Text can arrive without changing the document, when it was already deleted elsewhere. */
  private readonly onContent = (): void => {
    const tracked = trackingKey.getState(this.view.state);
    if (tracked === undefined || tracked.steps.length > 0) return;
    for (const { status } of tracked.placements.values()) {
      if (status === 'waiting') {
        this.settle();
        return;
      }
    }
  };

  private settle(): void {
    const { state } = this.view;
    const tracked = trackingKey.getState(state);
    if (tracked === undefined || this.view.isDestroyed) return;
    const threads = (this.threads ??= readThreads(this.options.comments));
    if (threads.length === 0 && tracked.placements.size === 0) return;

    const ownEdit = tracked.steps.every((step) => step.mapping !== null);
    const placements = new Map<string, Placement>();
    const repairs = new Map<string, Anchor>();
    for (const thread of threads) {
      const range = whereItShouldBe(state, thread, tracked, this.earlier.get(thread.id) ?? []);
      const anchor = range === null ? null : repairedAnchor(state, thread, range, ownEdit);
      if (anchor !== null && this.options.mayRepair()) {
        repairs.set(thread.id, anchor);
        this.remember(thread.id, thread.anchor);
        placements.set(thread.id, placeThread(state, { ...thread, anchor }));
      } else {
        if (ownEdit && range !== null && !hasItsEnds(state, thread.anchor)) {
          this.remember(thread.id, anchorFor(state, range));
        }
        placements.set(thread.id, placeThread(state, thread));
      }
    }
    if (repairs.size > 0) {
      const { comments } = this.options;
      comments.transact(() => {
        for (const [id, anchor] of repairs) replaceAnchor(comments, id, anchor, REPAIR);
      }, REPAIR);
    }
    const same = samePlacements(placements, tracked.placements);
    if (same && tracked.steps.length === 0) return;
    this.view.dispatch(state.tr.setMeta(trackingKey, same ? tracked.placements : placements));
  }

  private remember(id: string, anchor: Anchor | null): void {
    if (anchor === null) return;
    const [first, ...rest] = [...(this.earlier.get(id) ?? []), anchor];
    if (first === undefined) return;
    // The first is the whole phrase, so it stays.
    this.earlier.set(id, [first, ...rest.slice(1 - KEPT_ANCHORS)]);
  }
}

/**
 * Where a thread's range should be after the steps, if they broke it: it is gone or holds other
 * text. Null when they didn't, or when it can't be told.
 */
function whereItShouldBe(
  state: EditorState,
  thread: Thread,
  { settled, steps }: TrackingState,
  earlier: readonly Anchor[],
): Range | null {
  const [first] = steps;
  const last = steps.at(-1);
  if (first === undefined || last === undefined) return null;
  const was = settled.get(thread.id);
  const now = placeThread(state, thread);
  // Undo can bring back text beside the range, which then still reads the same.
  const unchanged =
    !last.undo &&
    was?.status === 'placed' &&
    now.status === 'placed' &&
    quoteOf(first.before, was) === quoteOf(state.doc, now);
  if (unchanged) return null;

  let range: Range | null = was?.status === 'placed' ? was : null;
  for (const step of steps) {
    // Undo can bring back text whose thread was already detached.
    if (step.undo && step === last) {
      const restored = widest(state, [thread.anchor, ...earlier]);
      if (restored !== null) return restored;
    }
    if (range === null) continue;
    range =
      step.mapping === null
        ? followText(step.before, step.after, range)
        : mapRange(range, step.mapping);
  }
  return range === null ? null : textRange(state.doc, range);
}

/**
 * The longest range that any of these anchors gives, following this device's undone deletions.
 * Only those whose own characters are there: one that lost them gives whatever was typed since
 * in the gap they left.
 */
function widest(state: EditorState, anchors: readonly Anchor[]): Range | null {
  let best: Range | null = null;
  for (const anchor of anchors) {
    if (!hasItsEnds(state, anchor)) continue;
    const place = resolveAnchor(state, anchor, true);
    if (place.status !== 'placed') continue;
    if (best === null || place.to - place.from > best.to - best.from) best = place;
  }
  return best;
}

/**
 * A new anchor for a thread, or null when it needs none or none can be made that everyone
 * resolves to exactly `range`. It needs none when its own gives `range`, or more: except after
 * this editor's own edit, where more is text typed over an end of it.
 */
function repairedAnchor(
  state: EditorState,
  thread: Thread,
  range: Range,
  ownEdit: boolean,
): Anchor | null {
  const now = resolveAnchor(state, thread.anchor);
  if (now.status === 'placed') {
    if (now.from === range.from && now.to === range.to) return null;
    if (!ownEdit && now.from <= range.from && now.to >= range.to) return null;
  }
  const anchor = anchorFor(state, range);
  if (anchor === null) return null;
  return placeThread(state, { ...thread, anchor }).status === 'placed' ? anchor : null;
}

/**
 * A range through an edit. Text typed just outside it stays outside, and so does text that
 * replaced its first or last character: an end whose character went moves in past that text.
 */
function mapRange(range: Range, mapping: Mapping): Range | null {
  const start = mapping.mapResult(range.from, 1);
  const end = mapping.mapResult(range.to, -1);
  const from = start.deletedAfter ? mapping.map(range.from + 1, 1) : start.pos;
  const to = end.deletedBefore ? mapping.map(range.to - 1, -1) : end.pos;
  return from < to ? { from, to } : null;
}

function mapPlacements(placements: Placements, mapping: Mapping): Placements {
  const mapped = new Map<string, Placement>();
  for (const [id, place] of placements) {
    const range = place.status === 'placed' ? mapRange(place, mapping) : null;
    if (range !== null) mapped.set(id, { status: 'placed', ...range });
    else mapped.set(id, place.status === 'waiting' ? place : { status: 'detached' });
  }
  return samePlacements(mapped, placements) ? placements : mapped;
}

function samePlacements(a: Placements, b: Placements): boolean {
  if (a.size !== b.size) return false;
  for (const [id, place] of a) {
    const other = b.get(id);
    if (other === undefined || other.status !== place.status) return false;
    if (place.status !== 'placed' || other.status !== 'placed') continue;
    if (place.from !== other.from || place.to !== other.to) return false;
  }
  return true;
}
