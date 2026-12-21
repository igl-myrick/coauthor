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
  let next = set.map(tr.mapping, tr.doc);
  const ranges: [number, number][] = [];
  tr.mapping.maps.forEach((map, index) => {
    const rest = tr.mapping.slice(index + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      ranges.push([rest.map(newStart, -1), rest.map(newEnd, 1)]);
    });
  });
  const size = tr.doc.content.size;
  for (const [start, end] of ranges) {
    const from = Math.max(0, Math.min(start, size));
    const to = Math.max(from, Math.min(end, size));
    // `find` also returns blocks that only touch the range, so those are drawn again too.
    next = next.remove(next.find(from, to));
    next = next.add(
      tr.doc,
      decorationsBetween(tr.doc, Math.max(0, from - 1), Math.min(size, to + 1)),
    );
  }
  return next;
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
