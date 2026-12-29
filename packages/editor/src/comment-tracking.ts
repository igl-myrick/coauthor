// Keeps track of where each comment thread, and the text a new comment is about, is as the document and its comments change (comments
// design, "Where a highlight is"). It writes nothing: following text never changes an anchor, and
// the record of moves leads from them to the text (docs/adr/0006).

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { Mapping } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import type * as Y from 'yjs';
import { placeLetters, placeThread, type Placement, type Range } from './comment-anchors';
import { lettersOf, readThreads, threadsMap, type Thread } from './comment-threads';
import type { TracedLetters } from './text-moves';
import { documentText, type DocumentText } from './text-recording';

export type CommentTrackingOptions = {
  /** The comments doc whose threads are tracked. */
  comments: Y.Doc;
};

type Placements = ReadonlyMap<string, Placement>;

/** What a new comment is about, while it is written: not in the comments doc yet. */
export type Draft = Pick<Thread, 'anchor' | 'quoteLength'>;

type Tracked = {
  threads: Placements;
  /** The new comment being written, and where its text is. */
  draft: { about: Draft; place: Placement } | null;
};

const NONE: Placements = new Map();
const trackingKey = new PluginKey<Tracked>('commentTracking');

/** Where each thread is, by ID; empty without tracking. The same map while nothing moves. */
export function threadPlacements(state: EditorState): Placements {
  return trackingKey.getState(state)?.threads ?? NONE;
}

/** Follows the text a new comment is about, and draws it, until given another or `null`. */
export function trackDraft(view: EditorView, draft: Draft | null): void {
  const { state } = view;
  const tracked = trackingKey.getState(state);
  if (tracked === undefined || (tracked.draft?.about ?? null) === draft) return;
  const next: Tracked = {
    ...tracked,
    draft: draft === null ? null : { about: draft, place: placeThread(state, draft) },
  };
  view.dispatch(state.tr.setMeta(trackingKey, next));
}

/** Where a new comment's text is now, tracked yet or not; null while it is gone. */
export function draftPlacement(state: EditorState, draft: Draft): Range | null {
  const tracked = trackingKey.getState(state)?.draft;
  return rangeOf(tracked?.about === draft ? tracked.place : placeThread(state, draft));
}

/** Where the tracked new comment's text is, for drawing it. */
export function trackedDraftRange(state: EditorState): Range | null {
  const tracked = trackingKey.getState(state)?.draft ?? null;
  return tracked === null ? null : rangeOf(tracked.place);
}

function rangeOf(place: Placement): Range | null {
  return place.status === 'placed' ? { from: place.from, to: place.to } : null;
}

export const CommentTracking = Extension.create<CommentTrackingOptions>({
  name: 'commentTracking',

  addProseMirrorPlugins() {
    const { options } = this;
    return [
      new Plugin<Tracked>({
        key: trackingKey,
        state: {
          init: () => ({ threads: NONE, draft: null }),
          apply(transaction, tracked) {
            const placed = transaction.getMeta(trackingKey) as Tracked | undefined;
            if (placed !== undefined) return placed;
            // Inside the new document until the view places them, right after this.
            return transaction.docChanged ? mapTracked(tracked, transaction.mapping) : tracked;
          },
        },
        view: (view) => new Tracker(view, options.comments),
      }),
    ];
  },
});

/** Places the threads after each change: once the edit is in the Y.Doc, and was recorded. */
class Tracker {
  private readonly content: Y.Doc | undefined;
  private threads: Thread[] | null = null;
  /** Each thread's letters, followed through the record when it was at `version`. */
  private traced = new Map<string, TracedLetters>();
  /** The same for the new comment's. */
  private tracedDraft: { about: Draft; letters: TracedLetters } | null = null;
  private version = -1;
  private placements: Placements = NONE;

  constructor(
    private readonly view: EditorView,
    private readonly comments: Y.Doc,
  ) {
    this.content = documentText(view.state)?.content;
    threadsMap(comments).observeDeep(this.onComments);
    this.content?.on('afterTransaction', this.onContent);
    this.place();
  }

  update(view: EditorView, previous: EditorState): void {
    if (view.state.doc !== previous.doc) this.place();
  }

  destroy(): void {
    threadsMap(this.comments).unobserveDeep(this.onComments);
    this.content?.off('afterTransaction', this.onContent);
  }

  private readonly onComments = (): void => {
    this.threads = null;
    this.traced.clear();
    this.place();
  };

  /** The record changes after the text. Text can also arrive already deleted, and so unseen. */
  private readonly onContent = (): void => {
    const draft = trackingKey.getState(this.view.state)?.draft;
    const waiting =
      draft?.place.status === 'waiting' ||
      [...this.placements.values()].some(({ status }) => status === 'waiting');
    if (waiting || documentText(this.view.state)?.moves.version !== this.version) this.place();
  };

  private place(): void {
    const { state } = this.view;
    const text = documentText(state);
    const tracked = trackingKey.getState(state);
    if (text === null || tracked === undefined || this.view.isDestroyed) return;
    const { version } = text.moves;
    if (version !== this.version) {
      this.traced.clear();
      this.tracedDraft = null;
    }
    this.version = version;

    const placements = new Map<string, Placement>();
    const budget = text.moves.newBudget();
    for (const thread of (this.threads ??= readThreads(this.comments))) {
      let traced = this.traced.get(thread.id);
      if (traced === undefined) {
        traced = text.moves.follow(lettersOf(thread.anchor), budget);
        this.traced.set(thread.id, traced);
      }
      placements.set(thread.id, placeLetters(text, thread, traced));
    }
    // Usually where the change already mapped them: then nothing more to dispatch.
    const mapped = tracked.threads;
    if (samePlacements(placements, mapped)) this.placements = mapped;
    else if (!samePlacements(placements, this.placements)) this.placements = placements;
    const draft = this.placeDraft(text, tracked.draft);
    if (mapped === this.placements && draft === tracked.draft) return;
    const next: Tracked = { threads: this.placements, draft };
    this.view.dispatch(state.tr.setMeta(trackingKey, next));
  }

  /** The new comment where its text is now; the same object when that is where it was. */
  private placeDraft(text: DocumentText, draft: Tracked['draft']): Tracked['draft'] {
    if (draft === null) return null;
    const { about } = draft;
    if (this.tracedDraft?.about !== about) {
      this.tracedDraft = { about, letters: text.moves.follow(lettersOf(about.anchor)) };
    }
    const place = placeLetters(text, about, this.tracedDraft.letters);
    return samePlacement(place, draft.place) ? draft : { about, place };
  }
}

/** Threads placed in `before` and detached in `after`: their text is gone (4.10f). */
export function newlyDetached(before: Placements, after: Placements): string[] {
  if (before === after) return [];
  return [...after]
    .filter(([id, place]) => place.status === 'detached' && before.get(id)?.status === 'placed')
    .map(([id]) => id);
}

function mapTracked({ threads, draft }: Tracked, mapping: Mapping): Tracked {
  return {
    threads: mapPlacements(threads, mapping),
    draft: draft === null ? null : { ...draft, place: mapPlacement(draft.place, mapping) },
  };
}

function mapPlacements(placements: Placements, mapping: Mapping): Placements {
  const mapped = new Map<string, Placement>();
  for (const [id, place] of placements) mapped.set(id, mapPlacement(place, mapping));
  return samePlacements(mapped, placements) ? placements : mapped;
}

function mapPlacement(place: Placement, mapping: Mapping): Placement {
  if (place.status !== 'placed') return place;
  const from = mapping.map(place.from, 1);
  const to = mapping.map(place.to, -1);
  return from < to ? { status: 'placed', from, to } : { status: 'detached' };
}

function samePlacements(a: Placements, b: Placements): boolean {
  if (a.size !== b.size) return false;
  for (const [id, place] of a) {
    const other = b.get(id);
    if (other === undefined || !samePlacement(place, other)) return false;
  }
  return true;
}

function samePlacement(a: Placement, b: Placement): boolean {
  if (a.status !== 'placed' || b.status !== 'placed') return a.status === b.status;
  return a.from === b.from && a.to === b.to;
}
