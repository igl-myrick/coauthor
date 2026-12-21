import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * The blocks given `dir="auto"` (import/export design, "Direction"): those whose bullet,
 * number, checkbox, indentation or border follows the element's direction. Paragraphs,
 * headings and code blocks already take their text's direction from CSS (`unicode-bidi:
 * plaintext`), and decorating every one of them costs a long document about 6 ms a keystroke.
 */
export const BLOCK_DIRECTION_TYPES = ['listItem', 'taskItem', 'blockquote'] as const;

const TYPES: ReadonlySet<string> = new Set(BLOCK_DIRECTION_TYPES);

function decorationsBetween(doc: ProseMirrorNode, from: number, to: number): Decoration[] {
  const decorations: Decoration[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (TYPES.has(node.type.name)) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir: 'auto' }));
    }
  });
  return decorations;
}

/**
 * The set after an edit: mapped, then redrawn only where the edit landed, so a keystroke in a
 * long document doesn't walk all of it. The blocks around each changed range (`nodesBetween`
 * includes their ancestors) are dropped and decorated again.
 */
function update(set: DecorationSet, tr: Transaction): DecorationSet {
  // One range covering every step's change, carried forward through the later steps: linear
  // in the number of steps, where mapping each step's range through the rest is quadratic.
  let from = Infinity;
  let to = -Infinity;
  for (const map of tr.mapping.maps) {
    if (from <= to) {
      from = map.map(from, -1);
      to = map.map(to, 1);
    }
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      from = Math.min(from, newStart);
      to = Math.max(to, newEnd);
    });
  }
  const next = set.map(tr.mapping, tr.doc);
  if (from > to) return next;
  const size = tr.doc.content.size;
  const start = Math.max(0, Math.min(from, size) - 1);
  const end = Math.min(size, Math.max(to, start) + 1);
  // Drops exactly the blocks `nodesBetween` visits (those overlapping the range, not only
  // touching it) and draws them again: `find` alone also returns a block that ends at `start`,
  // which would be dropped and never drawn again.
  const stale = next.find(start, end).filter((old) => old.to > start && old.from < end);
  return next.remove(stale).add(tr.doc, decorationsBetween(tr.doc, start, end));
}

/**
 * `dir="auto"` on list items and quotes, so their bullets, numbers, checkboxes, indentation and
 * borders follow the direction of their own text, as their words already do. Display only: a decoration, not an
 * attribute, so nothing is stored and the schema is unchanged (ADR 0004).
 */
export const BlockDirection = Extension.create({
  name: 'blockDirection',

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: new PluginKey('blockDirection'),
        state: {
          init: (_, { doc }) =>
            DecorationSet.create(doc, decorationsBetween(doc, 0, doc.content.size)),
          apply: (tr, set) => (tr.docChanged ? update(set, tr) : set),
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
        },
      }),
    ];
  },
});
