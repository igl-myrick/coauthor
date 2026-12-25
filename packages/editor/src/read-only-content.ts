// A read-only editor never changes the document. Plugins change it by themselves, in answer to
// content that loads or arrives: autolink links an address, and the trailing node adds a paragraph
// at the end. The server refuses a viewer's changes, so those would look like lost edits of theirs
// (refused edits design, §1).

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';

/**
 * While the editor is read-only, lets only the Y.Doc's own changes in: content that loads or
 * arrives. Once it is editable, plugins catch up at the next transaction.
 */
export const ReadOnlyContent = Extension.create({
  name: 'readOnlyContent',

  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        key: new PluginKey('readOnlyContent'),
        filterTransaction: (transaction) =>
          !transaction.docChanged ||
          editor.isEditable ||
          transaction.getMeta(ySyncPluginKey) !== undefined,
      }),
    ];
  },
});
