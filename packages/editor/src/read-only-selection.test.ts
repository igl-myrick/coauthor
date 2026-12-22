// @vitest-environment jsdom
// The read-only selection extension (comments design, 4.10a). jsdom lays nothing out and has no `Selection.modify`: a stub stands in, and e2e/read-only-focus.e2e.ts checks
// where real browsers move.
import { editorExtensions } from './index';
import { Editor } from '@tiptap/core';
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
const press = (target: Element, init: KeyboardEventInit) =>
  !target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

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
  // A move that goes nowhere is tried again, in the same way.
  expect(new Set(modify.mock.calls.map(String))).toEqual(new Set([String(call)]));
});

test.each<[KeyboardEventInit, [string, string, string]]>([
  [{ key: 'ArrowLeft', altKey: true }, ['move', 'left', 'word']],
  [{ key: 'ArrowRight', metaKey: true, shiftKey: true }, ['extend', 'forward', 'lineboundary']],
])('on a Mac, %o moves the selection', (init, call) => {
  onMac();
  const { page } = setUp();
  expect(press(page, init)).toBe(true);
  // A move that goes nowhere is tried again, in the same way.
  expect(new Set(modify.mock.calls.map(String))).toEqual(new Set([String(call)]));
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
  await vi.waitFor(() => {
    const { from, to } = editor.state.selection;
    expect(editor.state.doc.textBetween(from, to, '|')).toBe('Hello brave|Last line');
  });
});

test('Ctrl+A works on a keyboard without Latin letters, and only on its A key', () => {
  const { editor, page } = setUp();
  expect(press(page, { key: 'й', code: 'KeyQ', ctrlKey: true })).toBe(false);
  // Where Q is in A's place, Ctrl+Q is not Ctrl+A.
  expect(press(page, { key: 'q', code: 'KeyA', ctrlKey: true })).toBe(false);
  expect(press(page, { key: 'ф', code: 'KeyA', ctrlKey: true })).toBe(true);
  expect(editor.state.selection).toMatchObject({ from: 1, to: 23 });
});

test('Ctrl+Shift+Home extends to the start of the document, and Ctrl+End goes to its end', async () => {
  const { editor, page } = setUp();
  const end = editor.state.doc.content.size - 1;
  press(page, { key: 'End', ctrlKey: true });
  await vi.waitFor(() => {
    expect(editor.state.selection).toMatchObject({ anchor: end, head: end });
  });
  expect(press(page, { key: 'Home', ctrlKey: true, shiftKey: true })).toBe(true);
  await vi.waitFor(() => {
    expect(editor.state.selection).toMatchObject({ anchor: end, head: 1 });
  });
});

test('on a Mac, Command with Up and Down goes to the ends of the document', async () => {
  onMac();
  const { editor, page } = setUp();
  press(page, { key: 'ArrowDown', metaKey: true });
  await vi.waitFor(() => {
    expect(editor.state.selection.head).toBe(editor.state.doc.content.size - 1);
  });
  press(page, { key: 'ArrowUp', metaKey: true });
  await vi.waitFor(() => {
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

test.each<['move' | 'extend', boolean, number]>([
  ['move', true, 6],
  ['extend', true, 1],
  ['move', false, 6],
])("a %s (by word: %s) isn't stopped by someone's caret", (alter, ctrlKey, anchor) => {
  const { editor, page } = setUp();
  const paragraph = page.querySelector('p');
  const text = paragraph?.firstChild;
  if (!paragraph || !text) throw new Error('no text');
  // Someone's caret, drawn before the text: Firefox steps into its label, not past it.
  const caret = document.createElement('span');
  caret.textContent = 'Ana';
  paragraph.prepend(caret);
  vi.spyOn(editor.view, 'posAtDOM').mockImplementation((node, offset) =>
    node === text ? offset + 1 : 1,
  );
  domSelection().collapse(paragraph, 0);
  modify.mockImplementation(() => {
    const selection = domSelection();
    if (selection.focusNode !== text) return;
    if (alter === 'move') selection.collapse(text, 5);
    else selection.extend(text, 5);
  });
  press(page, { key: 'ArrowRight', ctrlKey, shiftKey: alter === 'extend' });
  expect(editor.state.selection).toMatchObject({ anchor, head: 6 });
});

// "One" ends at 4, the rule is 5 to 6, and "Two" is 7 to 10.
test.each<[string, number, string, number]>([
  ['ArrowRight', 4, 'rule', 7],
  ['ArrowDown', 4, 'nowhere', 7],
  ['ArrowLeft', 7, 'rule', 4],
  ['ArrowUp', 7, 'nowhere', 4],
  ['ArrowLeft', 7, 'nowhere', 4],
  ['ArrowUp', 1, 'nowhere', 1],
])('%s at %i passes a rule when the browser lands on %s', (key, from, lands, to) => {
  for (const shiftKey of [false, true]) {
    const { editor, page } = setUp('<p>One</p><hr><p>Two</p>');
    editor.commands.setTextSelection(from);
    const rule = page.querySelector('hr');
    if (rule === null) throw new Error('no rule');
    modify.mockImplementation(() => {
      const index = [...page.childNodes].indexOf(rule);
      if (lands !== 'rule') return;
      if (shiftKey) domSelection().extend(page, index);
      else domSelection().collapse(page, index);
    });
    press(page, { key, shiftKey });
    expect(editor.state.selection).toMatchObject({ anchor: shiftKey ? from : to, head: to });
  }
});

// Browsers stop at a line break with nothing beside it, and at someone's caret before one.
test.each<[string, string, number, number]>([
  ['a second line break', '<p>aa<br><br>bb</p>', 4, 5],
  ['a line break that starts the block', '<p>aa</p><p><br>bb</p>', 5, 6],
  ["a line break after someone's caret", '<p>aa<br>bb</p>', 3, 4],
])('Right and Left pass %s', (_, content, before, after) => {
  for (const ctrlKey of [false, true]) {
    const { editor, page } = setUp(content);
    editor.commands.setTextSelection(before);
    press(page, { key: 'ArrowRight', ctrlKey });
    expect(editor.state.selection).toMatchObject({ anchor: after, head: after });
    press(page, { key: 'ArrowLeft', ctrlKey, shiftKey: true });
    expect(editor.state.selection).toMatchObject({ anchor: after, head: before });
  }
});

test('in right-to-left text, Left goes on and Right goes back', () => {
  // "שלום" ends at 5; the next paragraph starts at 7.
  const { editor, page } = setUp('<p>שלום</p><p>עולם</p>');
  editor.commands.setTextSelection(5);
  press(page, { key: 'ArrowLeft' });
  expect(editor.state.selection.head).toBe(7);
  press(page, { key: 'ArrowRight' });
  expect(editor.state.selection.head).toBe(5);
});

test("with nowhere to go, the browser's selection is put back in the text", () => {
  const { editor, page } = setUp('<hr><p>One</p>');
  editor.commands.setTextSelection(2);
  // Firefox goes to the rule; left there, ProseMirror would select it.
  modify.mockImplementation(() => {
    domSelection().collapse(page, 0);
  });
  press(page, { key: 'ArrowUp' });
  expect(editor.state.selection.head).toBe(2);
  expect(page.querySelector('p')?.contains(domSelection().focusNode)).toBe(true);
});

test('a word move at the end of the document stays there', () => {
  const { editor, page } = setUp();
  press(page, { key: 'End', ctrlKey: true });
  press(page, { key: 'ArrowRight', ctrlKey: true, shiftKey: true });
  const end = editor.state.doc.content.size - 1;
  expect(editor.state.selection).toMatchObject({ anchor: end, head: end });
});

test("a key's move is scrolled into view", async () => {
  const { page, scrolled } = setUp();
  // Mounting scrolls too, a moment later.
  await new Promise((resolve) => setTimeout(resolve, 100));
  scrolled.mockClear();
  press(page, { key: 'End', ctrlKey: true });
  await vi.waitFor(() => {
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
  // jsdom has no ClipboardEvent.
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.assign(paste, { clipboardData: { getData: () => 'pasted', types: ['text/plain'] } });
  page.dispatchEvent(paste);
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

/** Lays the page out: the caret's position, and the page's own place on the screen. */
function layOut(editor: Editor) {
  const coords = vi
    .spyOn(editor.view, 'coordsAtPos')
    .mockReturnValue({ left: 30, right: 30, top: 50, bottom: 70 });
  const parent = editor.view.dom.parentElement;
  if (parent === null) throw new Error('not mounted');
  vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 500));
  return { coords, parent };
}

const carets = () => [...document.querySelectorAll<HTMLElement>('.read-only-caret')];

test('shows a caret where the reader is, over the page and not in its text', () => {
  const { editor, page } = setUp();
  const { coords, parent } = layOut(editor);
  editor.commands.setTextSelection(3);
  const [caret, ...more] = carets();
  if (caret === undefined) throw new Error('no caret');
  expect(more).toEqual([]);
  expect(coords).toHaveBeenLastCalledWith(3, 1);
  expect(caret.parentElement).toBe(parent);
  expect(page.contains(caret)).toBe(false);
  expect(caret.getAttribute('aria-hidden')).toBe('true');
  expect(caret.style).toMatchObject({ left: '20px', top: '30px', height: '20px' });
});

test.each<[string, (editor: Editor) => void]>([
  ['text is selected', (editor) => editor.commands.setTextSelection({ from: 2, to: 4 })],
  ['the page loses focus', (editor) => editor.view.dom.blur()],
  ['the editor becomes editable', (editor) => editor.setEditable(true)],
  ['the editor is destroyed', (editor) => editor.destroy()],
])('no caret once %s', (_, act) => {
  const { editor } = setUp();
  layOut(editor);
  editor.commands.setTextSelection(3);
  expect(carets()).toHaveLength(1);
  act(editor);
  expect(carets()).toEqual([]);
});

test('the caret comes back with focus', () => {
  const { editor, page } = setUp();
  layOut(editor);
  page.blur();
  expect(carets()).toEqual([]);
  page.focus();
  expect(carets()).toHaveLength(1);
});

test('the caret moves when the page is laid out again', () => {
  let resized: () => void = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const { editor } = setUp();
  vi.unstubAllGlobals();
  const { coords } = layOut(editor);
  editor.commands.setTextSelection(3);
  coords.mockReturnValue({ left: 40, right: 40, top: 90, bottom: 110 });
  resized();
  expect(carets().map((caret) => caret.style.top)).toEqual(['70px']);
  editor.destroy();
  expect(disconnect).toHaveBeenCalledOnce();
});

test('a position that cannot be measured draws no caret', () => {
  const { editor } = setUp();
  const { coords } = layOut(editor);
  coords.mockImplementation(() => {
    throw new RangeError('not laid out');
  });
  editor.commands.setTextSelection(3);
  expect(editor.state.selection.head).toBe(3);
  expect(carets()).toEqual([]);
});

test('End draws the caret at the end of a wrapped line, until it moves again', () => {
  const { editor, page } = setUp();
  const { coords } = layOut(editor);
  press(page, { key: 'End' });
  // The same position is also the start of the next line, which is where 1 would draw it.
  expect(coords).toHaveBeenLastCalledWith(1, -1);
  press(page, { key: 'Home' });
  expect(coords).toHaveBeenLastCalledWith(1, 1);
});

test('the caret stays on its line through Down and through an edit', () => {
  const { editor, page } = setUp();
  const { coords } = layOut(editor);
  press(page, { key: 'End' });
  press(page, { key: 'ArrowDown' });
  expect(coords.mock.lastCall?.[1]).toBe(-1);
  // As the collaboration binding does it: an edit that sets the selection again.
  editor.chain().insertContentAt(20, '!').setTextSelection(1).run();
  expect(coords.mock.lastCall?.[1]).toBe(-1);
  press(page, { key: 'ArrowRight' });
  expect(coords.mock.lastCall?.[1]).toBe(1);
});

test('before any move, the caret is at the first text of a document that starts with a list', () => {
  const { doc } = setUp('<ul><li><p>Item</p></li></ul>');
  // Someone else opens it.
  const element = document.createElement('div');
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: editorExtensions(doc),
    editable: false,
    coreExtensionOptions: { tabindex: { value: '0' } },
  });
  editors.push(editor);
  const { coords } = layOut(editor);
  editor.view.dom.focus();
  expect(editor.state.selection.$head.parent.inlineContent).toBe(false);
  expect(coords).toHaveBeenLastCalledWith(3, 1);
  expect(carets()).toHaveLength(1);
});

test("where the browser doesn't move, at the edge of mixed-direction text, the caret stays", () => {
  // "abc " runs left to right, "שלום" right to left: before ש (5) is the line's right edge.
  const { editor, page } = setUp('<p>abc שלום</p>');
  editor.commands.setTextSelection(5);
  press(page, { key: 'ArrowRight' });
  expect(editor.state.selection.head).toBe(5);
});

test("where the browser doesn't move before a line break, the caret goes on a whole letter", () => {
  // WebKit stops before the last letter of a line when someone's caret is drawn after it.
  const { editor, page } = setUp('<p>One😀<br>Two</p>');
  editor.commands.setTextSelection(4);
  press(page, { key: 'ArrowRight' });
  expect(editor.state.selection.head).toBe(6);
});
