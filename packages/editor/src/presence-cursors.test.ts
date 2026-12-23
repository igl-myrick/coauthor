// @vitest-environment jsdom
// The cursor extension (presence design, 4.1b).
import { editorExtensions, redrawCursors, type CursorPerson, type PresenceSource } from './index';
import { Editor } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { fakePresence } from './test/fake-presence';

const A = '0190a000-0000-7000-8000-00000000000a';
const B = '0190a000-0000-7000-8000-00000000000b';
/** Whoever is at this device. */
const ME = '0190a000-0000-7000-8000-00000000000e';

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

const fakeSource = fakePresence;

const people: Record<string, CursorPerson> = {
  [A]: { name: 'Ada', color: 'blue' },
  [B]: { name: 'Bo', color: 'green' },
};
const describe = (userId: string): CursorPerson =>
  people[userId] ?? { name: 'Unknown user', color: 'gray' };

function editorOn(
  doc: Y.Doc,
  source: PresenceSource,
  describeUser: (userId: string) => CursorPerson = describe,
) {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(doc, { source, ownUserId: ME, describe: describeUser }),
  });
  editors.push(editor);
  return editor;
}

/** A relative position `index` characters into the first paragraph's text. */
function at(doc: Y.Doc, index: number): unknown {
  const paragraph = doc.getXmlFragment('default').get(0) as Y.XmlElement;
  const text = paragraph.get(0) as Y.XmlText;
  return Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index));
}

/** A doc whose first paragraph says "hello world", written through an editor. */
function helloDoc(): Y.Doc {
  const doc = new Y.Doc();
  const writer = editorOn(doc, fakeSource(doc.clientID));
  writer.commands.insertContent('hello world');
  return doc;
}

/** The plugin redraws on a zero-delay timer after a presence change. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const carets = (editor: Editor) => [...editor.view.dom.querySelectorAll('.presence-caret')];

test('draws a caret and label for a remote state with user.id', async () => {
  const doc = helloDoc();
  const source = fakeSource();
  const editor = editorOn(doc, source);
  source.put(new Map([[7, { user: { id: A }, cursor: { anchor: at(doc, 0), head: at(doc, 5) } }]]));
  await settle();

  const [caret] = carets(editor);
  expect(caret?.getAttribute('data-color')).toBe('blue');
  expect(caret?.querySelector('.presence-label')?.textContent).toBe('Ada');
  const selection = editor.view.dom.querySelector('.presence-selection');
  expect(selection?.getAttribute('data-color')).toBe('blue');
  expect(selection?.textContent).toBe('hello');
});

test('draws nothing for a state without user.id', async () => {
  const doc = helloDoc();
  const source = fakeSource();
  const editor = editorOn(doc, source);
  source.put(new Map([[7, { cursor: { anchor: at(doc, 1), head: at(doc, 1) } }]]));
  await settle();
  expect(carets(editor)).toEqual([]);
});

test('draws nothing for a state with a null cursor', async () => {
  const doc = helloDoc();
  const source = fakeSource();
  const editor = editorOn(doc, source);
  source.put(new Map([[7, { user: { id: A }, cursor: null }]]));
  await settle();
  expect(carets(editor)).toEqual([]);
});

test('draws every client of someone else', async () => {
  const doc = helloDoc();
  const source = fakeSource();
  const editor = editorOn(doc, source);
  source.put(
    new Map([
      [7, { user: { id: A }, cursor: { anchor: at(doc, 1), head: at(doc, 1) } }],
      [8, { user: { id: A }, cursor: { anchor: at(doc, 3), head: at(doc, 3) } }],
    ]),
  );
  await settle();
  expect(carets(editor)).toHaveLength(2);
});

test('does not draw this user’s other tabs and devices', async () => {
  const doc = helloDoc();
  const source = fakeSource();
  const editor = editorOn(doc, source);
  source.put(
    new Map([
      [7, { user: { id: ME }, cursor: { anchor: at(doc, 0), head: at(doc, 5) } }],
      [8, { user: { id: A }, cursor: { anchor: at(doc, 7), head: at(doc, 7) } }],
    ]),
  );
  await settle();
  expect(carets(editor).map((caret) => caret.getAttribute('data-user-id'))).toEqual([A]);
  expect(editor.view.dom.querySelector('.presence-selection')).toBeNull();
});

test('does not draw this device’s own client ID, whatever the doc’s is', async () => {
  const doc = helloDoc();
  const source = fakeSource(42);
  const editor = editorOn(doc, source);
  source.put(
    new Map([
      [42, { user: { id: A }, cursor: { anchor: at(doc, 1), head: at(doc, 1) } }],
      [doc.clientID, { user: { id: B }, cursor: { anchor: at(doc, 2), head: at(doc, 2) } }],
    ]),
  );
  await settle();
  const labels = carets(editor).map((caret) => caret.textContent);
  expect(labels).toEqual([expect.stringContaining('Bo')]);
});

test('redrawCursors picks up a new describe answer', async () => {
  const doc = helloDoc();
  const source = fakeSource();
  let name = 'Unknown user';
  const editor = editorOn(doc, source, () => ({ name, color: 'gray' }));
  source.put(new Map([[7, { user: { id: A }, cursor: { anchor: at(doc, 1), head: at(doc, 1) } }]]));
  await settle();
  expect(carets(editor)[0]?.textContent).toContain('Unknown user');
  name = 'Ada';
  redrawCursors(editor);
  await settle();
  expect(carets(editor)[0]?.textContent).toContain('Ada');
});

test('never writes a user into this device’s local state', () => {
  const doc = helloDoc();
  const source = fakeSource();
  const editor = editorOn(doc, source);
  editor.view.dom.dispatchEvent(new FocusEvent('focusin'));
  editor.commands.setTextSelection(3);
  const local = source.getLocalState();
  expect(local).not.toHaveProperty('user');
});

// Two `Y.Doc`s (CLAUDE.md, Yjs behaviour): a remote caret lands at the same place whatever
// order the updates arrive in, and isn't drawn before the content it points into.

test('cursors converge across update orders', async () => {
  const origin = helloDoc();
  const base = Y.encodeStateAsUpdate(origin);
  const before = Y.encodeStateVector(origin);
  const writer = editorOn(origin, fakeSource(origin.clientID));
  writer.commands.insertContentAt(1, 'well, ');
  const edit = Y.encodeStateAsUpdate(origin, before);
  const cursor = { anchor: at(origin, 8), head: at(origin, 8) };

  const positions = await Promise.all(
    [
      [base, edit],
      [edit, base],
    ].map(async (updates) => {
      const doc = new Y.Doc();
      for (const update of updates) Y.applyUpdate(doc, update);
      const source = fakeSource();
      const editor = editorOn(doc, source);
      source.put(new Map([[7, { user: { id: A }, cursor }]]));
      await settle();
      const [caret] = carets(editor);
      if (caret === undefined) throw new Error('no caret');
      return editor.view.posAtDOM(caret, 0);
    }),
  );
  expect(positions[0]).toBe(positions[1]);
});

test('no caret into text this device hasn’t received yet', async () => {
  const origin = helloDoc();
  const base = Y.encodeStateAsUpdate(origin);
  const before = Y.encodeStateVector(origin);
  const writer = editorOn(origin, fakeSource(origin.clientID));
  writer.commands.insertContentAt(1, 'well, ');
  const edit = Y.encodeStateAsUpdate(origin, before);
  // Inside the inserted text, which only the edit carries.
  const cursor = { anchor: at(origin, 3), head: at(origin, 3) };

  const doc = new Y.Doc();
  Y.applyUpdate(doc, base);
  const source = fakeSource();
  const editor = editorOn(doc, source);
  expect(editor.getText()).toBe('hello world');
  source.put(new Map([[7, { user: { id: A }, cursor }]]));
  await settle();
  expect(carets(editor)).toEqual([]);

  Y.applyUpdate(doc, edit);
  await settle();
  expect(carets(editor)).toHaveLength(1);
});
