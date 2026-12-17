// The read-only selection extension from `@coauthor/editor` (comments design, 4.10a), tested
// here because it needs a DOM, which `packages/editor`'s tests don't have. jsdom lays nothing
// out and has no `Selection.modify`: a stub stands in, and e2e/read-only-focus.e2e.ts checks
// where real browsers move.
import { editorExtensions } from '@coauthor/editor';
import { Editor } from '@tiptap/react';
import { fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';

type Modify = (alter?: string, direction?: string, granularity?: string) => void;

const modify = vi.fn<Modify>();
const editors: Editor[] = [];

beforeEach(() => {
  modify.mockReset();
  Object.defineProperty(Selection.prototype, 'modify', { configurable: true, value: modify });
});

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  Reflect.deleteProperty(Selection.prototype, 'modify');
  vi.restoreAllMocks();
});

/** A read-only editor on the page, with a place outside it to put the selection. */
function setUp(content = '<p>Hello brave</p><p>Last line</p>', editable = false) {
  const outside = document.createElement('p');
  outside.textContent = 'outside';
  const element = document.createElement('div');
  document.body.append(element, outside);
  const doc = new Y.Doc();
  const scrolled = vi.fn();
  const editor = new Editor({
    element,
    extensions: editorExtensions(doc),
    coreExtensionOptions: { tabindex: { value: '0' } },
    editorProps: {
      handleScrollToSelection: () => {
        scrolled();
        return true;
      },
    },
  });
  editors.push(editor);
  editor.commands.setContent(content);
  editor.commands.setTextSelection(1);
  editor.setEditable(editable);
  const page = editor.view.dom;
  page.focus();
  scrolled.mockClear();
  return { doc, editor, page, outside, scrolled };
}

/** Presses a key on `target`; true when the browser's own action was prevented. */
const press = (target: Element, init: KeyboardEventInit) => !fireEvent.keyDown(target, init);

function onMac() {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
}

function domSelection(): Selection {
  const selection = document.getSelection();
  if (selection === null) throw new Error('no selection');
  return selection;
}

const MOVES: [KeyboardEventInit, [string, string, string]][] = [
  [{ key: 'ArrowRight' }, ['move', 'right', 'character']],
  [{ key: 'ArrowLeft', shiftKey: true }, ['extend', 'left', 'character']],
  [{ key: 'ArrowRight', ctrlKey: true, shiftKey: true }, ['extend', 'right', 'word']],
  [{ key: 'ArrowUp' }, ['move', 'backward', 'line']],
  [{ key: 'ArrowDown', shiftKey: true }, ['extend', 'forward', 'line']],
  [{ key: 'Home' }, ['move', 'backward', 'lineboundary']],
  [{ key: 'End', shiftKey: true }, ['extend', 'forward', 'lineboundary']],
];

test.each(MOVES)('%o moves the selection', (init, call) => {
  const { page } = setUp();
  expect(press(page, init)).toBe(true);
  expect(modify.mock.calls).toEqual([call]);
});

test.each<[KeyboardEventInit, [string, string, string]]>([
  [{ key: 'ArrowLeft', altKey: true }, ['move', 'left', 'word']],
  [{ key: 'ArrowRight', metaKey: true, shiftKey: true }, ['extend', 'forward', 'lineboundary']],
])('on a Mac, %o moves the selection', (init, call) => {
  onMac();
  const { page } = setUp();
  expect(press(page, init)).toBe(true);
  expect(modify.mock.calls).toEqual([call]);
});

test.each<KeyboardEventInit>([
  // Back and forward in the browser.
  { key: 'ArrowLeft', altKey: true },
  { key: 'ArrowRight', metaKey: true },
  { key: 'ArrowRight', ctrlKey: true, altKey: true },
  { key: 'PageDown' },
  { key: 'c', ctrlKey: true },
])('%o is left to the browser', (init) => {
  const { page } = setUp();
  expect(press(page, init)).toBe(false);
  expect(modify).not.toHaveBeenCalled();
});

test('Ctrl+A selects the whole document', async () => {
  const { editor, page } = setUp();
  expect(press(page, { key: 'a', ctrlKey: true })).toBe(true);
  await waitFor(() => {
    const { from, to } = editor.state.selection;
    expect(editor.state.doc.textBetween(from, to, '|')).toBe('Hello brave|Last line');
  });
});

test('Ctrl+Shift+Home extends to the start of the document, and Ctrl+End goes to its end', async () => {
  const { editor, page } = setUp();
  const end = editor.state.doc.content.size - 1;
  press(page, { key: 'End', ctrlKey: true });
  await waitFor(() => {
    expect(editor.state.selection).toMatchObject({ anchor: end, head: end });
  });
  expect(press(page, { key: 'Home', ctrlKey: true, shiftKey: true })).toBe(true);
  await waitFor(() => {
    expect(editor.state.selection).toMatchObject({ anchor: end, head: 1 });
  });
});

test('on a Mac, Command with Up and Down goes to the ends of the document', async () => {
  onMac();
  const { editor, page } = setUp();
  press(page, { key: 'ArrowDown', metaKey: true });
  await waitFor(() => {
    expect(editor.state.selection.head).toBe(editor.state.doc.content.size - 1);
  });
  press(page, { key: 'ArrowUp', metaKey: true });
  await waitFor(() => {
    expect(editor.state.selection.head).toBe(1);
  });
});

test('a move that leaves the document is put back', () => {
  const { page, outside } = setUp();
  press(page, { key: 'End', ctrlKey: true });
  const { focusNode, focusOffset } = domSelection();
  modify.mockImplementation(() => {
    domSelection().collapse(outside.firstChild, 0);
  });
  expect(press(page, { key: 'ArrowRight' })).toBe(true);
  expect(domSelection().focusNode).toBe(focusNode);
  expect(domSelection().focusOffset).toBe(focusOffset);
});

test("a key starts from the document's selection when the browser's is elsewhere", () => {
  const { editor, page, outside } = setUp();
  domSelection().collapse(outside.firstChild, 2);
  let startedAt: number | undefined;
  modify.mockImplementation(() => {
    const { focusNode, focusOffset } = domSelection();
    if (focusNode !== null) startedAt = editor.view.posAtDOM(focusNode, focusOffset);
  });
  press(page, { key: 'ArrowRight' });
  expect(startedAt).toBe(1);
});

test('the editor has the new selection at once', () => {
  const { editor, page } = setUp();
  modify.mockImplementation(() => {
    const text = page.querySelector('p')?.firstChild;
    if (text) domSelection().setBaseAndExtent(text, 0, text, 5);
  });
  press(page, { key: 'ArrowRight', ctrlKey: true, shiftKey: true });
  expect(editor.state.selection).toMatchObject({ anchor: 1, head: 6 });
});

test("a key's move is scrolled into view", async () => {
  const { page, scrolled } = setUp();
  // Mounting scrolls too, a moment later.
  await new Promise((resolve) => setTimeout(resolve, 100));
  scrolled.mockClear();
  press(page, { key: 'End', ctrlKey: true });
  await waitFor(() => {
    expect(scrolled).toHaveBeenCalled();
  });
});

test('while editable, keys and attributes are left alone', () => {
  const { page } = setUp(undefined, true);
  expect(page.hasAttribute('aria-readonly')).toBe(false);
  // Not up and down: ProseMirror measures those, which jsdom can't.
  for (const [init, [, , by]] of MOVES) if (by !== 'line') press(page, init);
  // ProseMirror may ask the browser where a line ends, but never to move by our units.
  const ours = MOVES.map(([, call]) => call.join());
  expect(modify.mock.calls.filter((call) => ours.includes(call.join()))).toEqual([]);
});

test('keys inside a focused link are left alone', () => {
  const { page } = setUp('<p><a href="https://example.com">a link</a> here</p>');
  const link = page.querySelector('a');
  if (link === null) throw new Error('no link');
  link.focus();
  expect(document.activeElement).toBe(link);
  expect(press(link, { key: 'ArrowRight' })).toBe(false);
  expect(press(link, { key: 'Home' })).toBe(false);
  expect(modify).not.toHaveBeenCalled();
});

test('a browser without Selection.modify leaves the keys alone', () => {
  const { page } = setUp();
  Reflect.deleteProperty(Selection.prototype, 'modify');
  expect(press(page, { key: 'ArrowRight' })).toBe(false);
});

test('no key or paste changes the document', () => {
  const { doc, editor, page } = setUp();
  press(page, { key: 'a', ctrlKey: true });
  const content = editor.getJSON();
  const vector = Y.encodeStateVector(doc);
  for (const key of ['x', 'Enter', 'Backspace', 'Delete']) press(page, { key });
  for (const key of ['b', 'z', 'x']) press(page, { key, ctrlKey: true });
  fireEvent.paste(page, { clipboardData: { getData: () => 'pasted', types: ['text/plain'] } });
  expect(editor.getJSON()).toEqual(content);
  expect(Y.encodeStateVector(doc)).toEqual(vector);
});

test('becoming editable, and back, keeps focus and the selection', () => {
  const { editor, page } = setUp();
  editor.commands.setTextSelection({ from: 2, to: 4 });
  for (const editable of [true, false]) {
    editor.setEditable(editable);
    expect(editor.state.selection).toMatchObject({ from: 2, to: 4 });
    expect(document.activeElement).toBe(page);
  }
});
