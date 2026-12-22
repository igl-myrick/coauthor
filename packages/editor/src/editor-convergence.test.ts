// @vitest-environment jsdom
// CLAUDE.md's Yjs test layer: two editors bound through `editorExtensions` converge whatever
// order their updates arrive in, and undo only reverts this editor's own changes.
import { CONTENT_FIELD, editorExtensions } from './index';
import { Editor } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';
import * as Y from 'yjs';

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function bound(doc: Y.Doc): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(doc),
  });
  editors.push(editor);
  return editor;
}

/** Records every update `doc` produces locally. */
function recordUpdates(doc: Y.Doc): Uint8Array[] {
  const updates: Uint8Array[] = [];
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') updates.push(update);
  });
  return updates;
}

function applyAll(doc: Y.Doc, updates: Uint8Array[]) {
  for (const update of updates) Y.applyUpdate(doc, update, 'remote');
}

function typeIn(editor: Editor, text: string) {
  editor.commands.insertContent(text);
}

test.each([
  ['in order', false],
  ['in reverse order', true],
])('edits converge with updates applied %s', (_label, reversed) => {
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const fromA = recordUpdates(docA);
  const fromB = recordUpdates(docB);
  const editorA = bound(docA);
  const editorB = bound(docB);

  typeIn(editorA, 'Alpha');
  typeIn(editorA, ' one');
  typeIn(editorB, 'Beta');
  typeIn(editorB, ' two');

  const order = (updates: Uint8Array[]) => (reversed ? [...updates].reverse() : updates);
  applyAll(docB, order(fromA));
  applyAll(docA, order(fromB));

  expect(Y.encodeStateVector(docA)).toEqual(Y.encodeStateVector(docB));
  expect(docA.getXmlFragment(CONTENT_FIELD).toJSON()).toEqual(
    docB.getXmlFragment(CONTENT_FIELD).toJSON(),
  );
  expect(editorA.getJSON()).toEqual(editorB.getJSON());
  expect(editorA.getText()).toContain('Alpha one');
  expect(editorA.getText()).toContain('Beta two');
});

test('undo removes only local changes', () => {
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const editorA = bound(docA);
  const editorB = bound(docB);
  const fromB = recordUpdates(docB);

  typeIn(editorA, 'mine');
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA), 'remote');
  editorB.commands.focus('end');
  typeIn(editorB, ' theirs');
  applyAll(docA, fromB);
  expect(editorA.getText()).toContain('theirs');

  editorA.commands.undo();

  expect(editorA.getText()).toContain('theirs');
  expect(editorA.getText()).not.toContain('mine');
});
