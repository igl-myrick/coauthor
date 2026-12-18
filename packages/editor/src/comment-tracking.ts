// Keeps track of where each comment thread is as the document and its comments change (comments
// design, "Where a highlight is"). It writes nothing: the anchors stay as they were made, and
// the record of moves leads from them to the text (docs/adr/0006).

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { Mapping } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import type * as Y from 'yjs';
import { placeLetters, type Placement } from './comment-anchors';
import { lettersOf, readThreads, threadsMap, type Thread } from './comment-threads';
import type { TracedLetters } from './text-moves';
import { documentText } from './text-recording';

export type CommentTrackingOptions = {
  /** The comments doc whose threads are tracked. */
  comments: Y.Doc;
};

type Placements = ReadonlyMap<string, Placement>;

const NONE: Placements = new Map();
const trackingKey = new PluginKey<Placements>('commentTracking');

/** Where each thread is, by ID; empty without tracking. The same map while nothing moves. */
export function threadPlacements(state: EditorState): Placements {
  return trackingKey.getState(state) ?? NONE;
}

export const CommentTracking = Extension.create<CommentTrackingOptions>({
  name: 'commentTracking',

  addProseMirrorPlugins() {
    const { options } = this;
    return [
      new Plugin<Placements>({
        key: trackingKey,
        state: {
          init: () => NONE,
          apply(transaction, placements) {
            const placed = transaction.getMeta(trackingKey) as Placements | undefined;
            if (placed !== undefined) return placed;
            // Inside the new document until the view places them, right after this.
            return transaction.docChanged
              ? mapPlacements(placements, transaction.mapping)
              : placements;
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
    const waiting = [...this.placements.values()].some(({ status }) => status === 'waiting');
    if (waiting || documentText(this.view.state)?.moves.version !== this.version) this.place();
  };

  private place(): void {
    const { state } = this.view;
    const text = documentText(state);
    if (text === null || this.view.isDestroyed) return;
    const { version } = text.moves;
    if (version !== this.version) this.traced.clear();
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
    const mapped = threadPlacements(state);
    if (samePlacements(placements, mapped)) this.placements = mapped;
    else if (!samePlacements(placements, this.placements)) this.placements = placements;
    if (mapped === this.placements) return;
    this.view.dispatch(state.tr.setMeta(trackingKey, this.placements));
  }
}

/** Threads placed in `before` and detached in `after`: their text is gone (4.10f). */
export function newlyDetached(before: Placements, after: Placements): string[] {
  if (before === after) return [];
  return [...after]
    .filter(([id, place]) => place.status === 'detached' && before.get(id)?.status === 'placed')
    .map(([id]) => id);
}

function mapPlacements(placements: Placements, mapping: Mapping): Placements {
  const mapped = new Map<string, Placement>();
  for (const [id, place] of placements) {
    if (place.status !== 'placed') {
      mapped.set(id, place);
      continue;
    }
    const from = mapping.map(place.from, 1);
    const to = mapping.map(place.to, -1);
    mapped.set(id, from < to ? { status: 'placed', from, to } : { status: 'detached' });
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
