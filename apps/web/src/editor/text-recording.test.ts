// Every editor writes down where its edits move text (docs/adr/0006). Tested here because it
// needs an editor, so a DOM, which `packages/editor`'s tests don't have.
import { editorExtensions } from '@coauthor/editor';
import { readMoves } from '@coauthor/editor/comments';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  device,
  EDITS,
  forgetUndo,
  newUndoStep,
  send,
  THREE_LINES,
  type Device,
} from '../test/comment-devices';

const devices: Device[] = [];

afterEach(() => {
  for (const opened of devices.splice(0)) opened.destroy();
});

function open(content?: string): Device {
  const opened = device(content === undefined ? {} : { content });
  newUndoStep(opened);
  devices.push(opened);
  return opened;
}

const moves = (on: { content: Y.Doc }) => readMoves(on.content);
const lengths = (on: Device) => moves(on).map((move) => move[4]);

describe('records', () => {
  test.each(EDITS.filter(([, , shows]) => shows !== 'detached'))('%s', (_, edit) => {
    const on = open(THREE_LINES);
    edit(on);
    expect(moves(on).length).toBeGreaterThan(0);
  });

  test('only the text that moved, as few runs as it takes', () => {
    const on = open(THREE_LINES);
    on.editor.chain().setTextSelection(on.find('brave').from).splitBlock().run();
    expect(lengths(on)).toEqual(['brave new world'.length]);
  });

  test('undo, and redo, of an edit that moved text', () => {
    const on = open(THREE_LINES);
    on.editor.chain().setTextSelection(on.find('brave').from).splitBlock().run();
    on.editor.commands.undo();
    expect(lengths(on)).toEqual([15, 15]);
    on.editor.commands.redo();
    expect(lengths(on)).toEqual([15, 15, 15]);
  });

  test('a deletion that was undone', () => {
    const on = open(THREE_LINES);
    on.editor.commands.deleteRange(on.find('brave new'));
    expect(moves(on)).toEqual([]);
    on.editor.commands.undo();
    expect(lengths(on)).toEqual(['brave new'.length]);
    on.editor.commands.undo();
    expect(lengths(on)).toEqual(['brave new'.length]);
  });

  test('without any comments to follow', () => {
    const doc = new Y.Doc();
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: editorExtensions(doc),
    });
    editor.commands.setContent('<p>Hello world</p>');
    editor.chain().setTextSelection(7).splitBlock().run();
    expect(moves({ content: doc }).map((move) => move[4])).toEqual(['world'.length]);
    editor.destroy();
  });

  test('when the plugins changed after the editor opened', () => {
    const on = open(THREE_LINES);
    // As a toolbar menu does; every plugin's view starts again.
    on.editor.unregisterPlugin('tabindex');
    on.editor.chain().setTextSelection(on.find('brave').from).splitBlock().run();
    on.editor.commands.undo();
    expect(lengths(on)).toEqual([15, 15]);
  });
});

describe('records nothing', () => {
  test.each<[string, (on: Device) => void]>([
    [
      'typing',
      (on) => {
        on.editor.commands.insertContentAt(on.find('brave').from, 'very ');
      },
    ],
    [
      'typing over text',
      (on) => {
        on.editor.commands.insertContentAt(on.find('brave new'), 'old');
      },
    ],
    [
      'a deletion',
      (on) => {
        on.editor.commands.deleteRange(on.find('brave '));
      },
    ],
    [
      'bold',
      (on) => {
        on.editor.chain().setTextSelection(on.find('brave')).toggleBold().run();
      },
    ],
    [
      'a selection',
      (on) => {
        on.editor.commands.setTextSelection(on.find('brave'));
      },
    ],
    [
      'new content in place of the old',
      (on) => {
        on.editor.commands.setContent('<p>Something else</p>');
      },
    ],
  ])('for %s', (_, edit) => {
    const on = open(THREE_LINES);
    edit(on);
    expect(moves(on)).toEqual([]);
  });

  test("for someone else's edit, which they recorded", () => {
    const a = open(THREE_LINES);
    const b = open();
    send('content', a, b);
    a.editor.chain().setTextSelection(a.find('brave').from).splitBlock().run();
    send('content', a, b);
    expect(b.editor.getText()).toBe(a.editor.getText());
    expect(moves(b)).toEqual(moves(a));
    expect(moves(b)).toHaveLength(1);
    a.editor.commands.undo();
    send('content', a, b);
    expect(moves(b)).toEqual(moves(a));
  });

  test('once the editor is gone', () => {
    const on = open(THREE_LINES);
    on.editor.destroy();
    const manager = new Y.UndoManager(on.content.getText('other'));
    on.content.getText('other').insert(0, 'a');
    manager.undo();
    manager.redo();
    expect(moves(on)).toEqual([]);
  });
});

test('a record is not a step to undo', () => {
  const on = open(THREE_LINES);
  on.editor.chain().setTextSelection(on.find('brave').from).splitBlock().run();
  on.editor.commands.undo();
  expect(on.editor.getText({ blockSeparator: '|' })).toBe(
    'First line|Hello brave new world|Last line',
  );
  expect(on.editor.can().redo()).toBe(true);
  on.editor.commands.redo();
  expect(on.editor.getText({ blockSeparator: '|' })).toContain('Hello |brave new world');
});

describe('typing over text', () => {
  const typeOver = (on: Device, phrase: string, typed: string) => {
    const { from, to } = on.find(phrase);
    on.editor.view.dispatch(on.editor.state.tr.insertText(typed, from, to));
  };

  test('types the kept letters again, keeping their formatting, and the docs still match', () => {
    const on = open('<p>Hello <strong>brave</strong> new</p>');
    typeOver(on, 'brave', 'bold');
    expect(on.editor.getHTML()).toBe('<p>Hello <strong>bold</strong> new</p>');
    // A second editor on the same content shows the same.
    const other = open();
    send('content', on, other);
    expect(other.editor.getHTML()).toBe(on.editor.getHTML());
  });

  test('keeps marks with attributes on the kept letters: a link, italic', () => {
    const on = open('<p>Hello <a href="https://example.com/"><em>brave</em></a> new</p>');
    typeOver(on, 'brave', 'bold');
    const html = on.editor.getHTML();
    expect(html).toContain('<em>bold</em>');
    expect(html).toMatch(/<a [^>]*href="https:\/\/example\.com\/"[^>]*><em>bold<\/em><\/a>/);
    const other = open();
    send('content', on, other);
    expect(other.editor.getHTML()).toBe(html);
  });

  test('types several kept letters again at either end, and the docs still match', () => {
    const on = open(THREE_LINES);
    // "bra" kept at the start, " new" at the end.
    typeOver(on, 'brave new', 'brand new');
    expect(on.editor.getText({ blockSeparator: '|' })).toContain('Hello brand new world');
    const other = open();
    send('content', on, other);
    expect(other.editor.getHTML()).toBe(on.editor.getHTML());
  });

  test('types a kept emoji again whole, and the docs still match', () => {
    const on = open('<p>Hello 🙂brave new</p>');
    typeOver(on, '🙂brave', '🙂bold'); // keeps "🙂b"
    const text = on.editor.getText();
    expect(text).toContain('Hello 🙂bold new');
    expect(text).not.toContain('\uFFFD');
    const other = open();
    send('content', on, other);
    expect(other.editor.getHTML()).toBe(on.editor.getHTML());
  });

  test('is one undo step', () => {
    const on = open(THREE_LINES);
    forgetUndo(on);
    typeOver(on, 'brave new', 'bold');
    on.editor.commands.undo();
    expect(on.editor.getText({ blockSeparator: '|' })).toBe(
      'First line|Hello brave new world|Last line',
    );
    expect(on.editor.can().undo()).toBe(false);
  });

  test('of a long paragraph of many pieces costs about what replacing it does', () => {
    const timeToType = (typed: string) => {
      // 10,000 letters written back to front, so each is a Yjs item of its own.
      const on = open();
      const paragraph = new Y.XmlElement('paragraph');
      const text = new Y.XmlText();
      on.content.getXmlFragment('default').insert(0, [paragraph]);
      paragraph.insert(0, [text]);
      for (let index = 0; index < 10_000; index++) text.insert(0, 'a');
      const { from, to } = on.find('a'.repeat(10_000));
      const started = performance.now();
      on.editor.view.dispatch(on.editor.state.tr.insertText(typed.repeat(10_000), from, to));
      const took = performance.now() - started;
      expect(on.editor.state.doc.textContent).toBe(typed.repeat(10_000));
      return took;
    };
    // "b" keeps nothing; "a" keeps every letter, all typed again. Walking the paragraph from
    // its start for each one took over ten times as long.
    const replacing = timeToType('b');
    expect(timeToType('a')).toBeLessThan(3 * replacing + 50);
  }, 60_000);

  test('records no move', () => {
    const on = open(THREE_LINES);
    typeOver(on, 'brave new', 'bold');
    expect(moves(on)).toEqual([]);
  });

  test('typing over letters whose formatting changes keeps each part’s formatting', () => {
    const on = open('<p>Hello <strong>bra</strong>ve new world</p>');
    // Keeps the bold "bra" and the plain " new"; ProseMirror makes all it types bold, like "bra".
    typeOver(on, 'brave new', 'brand new');
    const html = on.editor.getHTML();
    expect(html).toBe('<p>Hello <strong>brand new</strong> world</p>');
    const other = open();
    send('content', on, other);
    expect(other.editor.getHTML()).toBe(html);
  });

  test('typing over letters this device typed earlier types none of the rest again', () => {
    const on = open();
    on.editor.commands.insertContent('Hello brave new world');
    newUndoStep(on);
    typeOver(on, 'brave new', 'bold');
    expect(on.editor.getText()).toBe('Hello bold world');
    // "Hello " and " world" are this device's too, but older: they keep their letters.
    expect(moves(on)).toEqual([]);
    const other = open();
    send('content', on, other);
    expect(other.editor.getHTML()).toBe(on.editor.getHTML());
  });
});
