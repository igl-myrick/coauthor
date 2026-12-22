// Comment threads' highlights on the page (comments design, 4.10c): decorations, so drawing them
// never changes the document. The app says which threads to show and which is selected; the text
// a new comment is about is drawn while `trackDraft` follows it.

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { Range } from './comment-anchors';
import { threadPlacements, trackedDraftRange } from './comment-tracking';

export type HighlightView = {
  /** The threads whose highlights are drawn: none after a `contentError`, or for resolved ones. */
  shown: ReadonlySet<string>;
  selected: string | null;
};

type Highlights = { view: HighlightView; set: DecorationSet };

const NOTHING: HighlightView = { shown: new Set(), selected: null };
const highlightsKey = new PluginKey<Highlights>('commentHighlights');

/** Draws these highlights; does nothing when they are what is drawn already. */
export function setCommentHighlights(view: EditorView, next: HighlightView): void {
  const current = highlightsKey.getState(view.state)?.view;
  if (current === undefined || sameView(current, next)) return;
  view.dispatch(view.state.tr.setMeta(highlightsKey, next));
}

/** The shown threads whose highlight holds `pos`, the shortest first, then by where they start. */
export function threadsAt(state: EditorState, pos: number): string[] {
  const shown = highlightsKey.getState(state)?.view.shown ?? NOTHING.shown;
  const found: { id: string; from: number; length: number }[] = [];
  for (const [id, place] of threadPlacements(state)) {
    if (!shown.has(id) || place.status !== 'placed') continue;
    if (place.from <= pos && pos < place.to) {
      found.push({ id, from: place.from, length: place.to - place.from });
    }
  }
  return found
    .sort((a, b) => a.length - b.length || a.from - b.from || (a.id < b.id ? -1 : 1))
    .map(({ id }) => id);
}

/** After `CommentTracking`, whose placements it reads in the same transaction. */
export const CommentHighlights = Extension.create({
  name: 'commentHighlights',
  // After `CommentTracking` (100): a lower priority puts its plugin later.
  priority: 50,

  addProseMirrorPlugins() {
    return [
      new Plugin<Highlights>({
        key: highlightsKey,
        state: {
          init: (_, state) => ({ view: NOTHING, set: build(state, NOTHING) }),
          apply(transaction, highlights, before, after) {
            const view = transaction.getMeta(highlightsKey) as HighlightView | undefined;
            if (view !== undefined) return { view, set: build(after, view) };
            // Typing moves the drawn highlights with the text, without drawing them again.
            if (transaction.docChanged) {
              return { ...highlights, set: highlights.set.map(transaction.mapping, after.doc) };
            }
            // The threads or the new comment's text were placed again.
            if (
              threadPlacements(after) !== threadPlacements(before) ||
              !sameRange(trackedDraftRange(after), trackedDraftRange(before))
            ) {
              return { ...highlights, set: build(after, highlights.view) };
            }
            return highlights;
          },
        },
        props: {
          decorations: (state) => highlightsKey.getState(state)?.set ?? DecorationSet.empty,
        },
      }),
    ];
  },
});

function build(state: EditorState, view: HighlightView): DecorationSet {
  const decorations: Decoration[] = [];
  for (const [id, place] of threadPlacements(state)) {
    if (!view.shown.has(id) || place.status !== 'placed') continue;
    const selected = id === view.selected ? ' comment-highlight-selected' : '';
    decorations.push(
      Decoration.inline(place.from, place.to, {
        class: `comment-highlight${selected}`,
        'data-thread-id': id,
      }),
    );
  }
  const draft = trackedDraftRange(state);
  if (draft !== null) {
    decorations.push(
      Decoration.inline(draft.from, draft.to, {
        class: 'comment-highlight comment-highlight-preview',
      }),
    );
  }
  return DecorationSet.create(state.doc, decorations);
}

function sameRange(a: Range | null, b: Range | null): boolean {
  return a?.from === b?.from && a?.to === b?.to;
}

function sameView(a: HighlightView, b: HighlightView): boolean {
  if (a.selected !== b.selected || a.shown.size !== b.shown.size) return false;
  for (const id of a.shown) if (!b.shown.has(id)) return false;
  return true;
}
