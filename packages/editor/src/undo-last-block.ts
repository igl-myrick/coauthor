// Undo never leaves the document without a block. Undoing the first thing written in a new document
// would remove the only block there is, and the Yjs binding takes a document that had content and
// has none for one it can't show: it stops editing, for everyone who has it open.

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { CONTENT_FIELD } from './content-extensions';

/**
 * Before undo or redo deletes the only block, puts an empty paragraph beside it. It is part of the
 * same step, so the next redo or undo takes it away again.
 */
export const UndoLastBlock = Extension.create({
  name: 'undoLastBlock',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('undoLastBlock'),
        view: ({ state }) => {
          const manager = yUndoPluginKey.getState(state)?.undoManager;
          if (manager === undefined) return {};
          const fragment = manager.doc.getXmlFragment(CONTENT_FIELD);
          const { deleteFilter } = manager;
          // Asked about each item right before it is deleted, inside the undo's own transaction.
          manager.deleteFilter = (item) => {
            if (!deleteFilter(item)) return false;
            if (item.parent === fragment && !item.deleted && fragment.length === 1) {
              fragment.push([new Y.XmlElement('paragraph')]);
            }
            return true;
          };
          return {
            destroy: () => {
              manager.deleteFilter = deleteFilter;
            },
          };
        },
      }),
    ];
  },
});
