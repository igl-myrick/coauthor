import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/** The blocks that take their direction from their own text (import/export design, "Direction"). */
export const BLOCK_DIRECTION_TYPES = [
  'paragraph',
  'heading',
  'listItem',
  'taskItem',
  'blockquote',
  'codeBlock',
] as const;

const TYPES: ReadonlySet<string> = new Set(BLOCK_DIRECTION_TYPES);

function decorate(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (TYPES.has(node.type.name)) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir: 'auto' }));
    }
  });
  return DecorationSet.create(doc, decorations);
}

/**
 * `dir="auto"` on every block, so a block's bullets, numbers, checkbox and indentation follow
 * the direction of its own text, as its words already do. Display only: a decoration, not an
 * attribute, so nothing is stored and the schema is unchanged (ADR 0004).
 */
export const BlockDirection = Extension.create({
  name: 'blockDirection',

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: new PluginKey('blockDirection'),
        state: {
          init: (_, { doc }) => decorate(doc),
          apply: (tr, set) => (tr.docChanged ? decorate(tr.doc) : set),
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
