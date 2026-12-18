// Comment highlights drawn on the page (comments design, 4.10c). Tested here because they need
// an editor, so a DOM.
import { setCommentHighlights, threadsAt, type HighlightView } from '@coauthor/editor/comments';
import { afterEach, expect, test } from 'vitest';
import { device, THREE_LINES, type Device } from '../test/comment-devices';

const devices: Device[] = [];

afterEach(() => {
  for (const opened of devices.splice(0)) opened.destroy();
});

function open(): Device {
  const opened = device({ content: THREE_LINES });
  devices.push(opened);
  return opened;
}

const view = (patch: Partial<HighlightView>): HighlightView => ({
  shown: new Set(),
  selected: null,
  preview: null,
  ...patch,
});

/** What each drawn highlight covers, in document order. */
function drawn(on: Device): { id: string; text: string; selected: boolean }[] {
  const found = new Map<string, { id: string; text: string; selected: boolean }>();
  for (const span of on.editor.view.dom.querySelectorAll<HTMLElement>('.comment-highlight')) {
    const id = span.dataset['threadId'] ?? 'preview';
    const entry = found.get(id) ?? { id, text: '', selected: false };
    entry.text += span.textContent;
    entry.selected ||= span.classList.contains('comment-highlight-selected');
    found.set(id, entry);
  }
  return [...found.values()];
}

test('draws nothing by default', () => {
  const on = open();
  on.comment('brave new', 'a');
  expect(drawn(on)).toEqual([]);
});

test('draws a highlight for each shown, placed thread', () => {
  const on = open();
  on.comment('brave', 'a');
  on.comment('Last', 'b');
  setCommentHighlights(on.editor.view, view({ shown: new Set(['a']) }));
  expect(drawn(on)).toEqual([{ id: 'a', text: 'brave', selected: false }]);
});

test('marks the selected thread', () => {
  const on = open();
  on.comment('brave', 'a');
  setCommentHighlights(on.editor.view, view({ shown: new Set(['a']), selected: 'a' }));
  expect(drawn(on)).toEqual([{ id: 'a', text: 'brave', selected: true }]);
});

test('draws a preview without a thread', () => {
  const on = open();
  setCommentHighlights(on.editor.view, view({ preview: on.find('new world') }));
  expect(drawn(on)).toEqual([{ id: 'preview', text: 'new world', selected: false }]);
  expect(on.editor.view.dom.querySelector('.comment-highlight-preview')).not.toBeNull();
});

test('a preview stays on its text through edits, when the highlights are drawn again', () => {
  const on = open();
  on.comment('brave', 'a');
  setCommentHighlights(
    on.editor.view,
    view({ shown: new Set(['a']), preview: on.find('new world') }),
  );
  on.editor.commands.insertContentAt(1, 'Oh, ');
  // A thread arrives: new placements, with no change to the text, and the highlights are drawn
  // again.
  on.comment('Last', 'b');
  expect(drawn(on)).toEqual([
    { id: 'a', text: 'brave', selected: false },
    { id: 'preview', text: 'new world', selected: false },
  ]);
});

test('draws nothing for a detached thread', () => {
  const on = open();
  on.comment('brave', 'a');
  setCommentHighlights(on.editor.view, view({ shown: new Set(['a']) }));
  on.editor.commands.deleteRange(on.find('brave'));
  expect(drawn(on)).toEqual([]);
});

test('follows typing before it', () => {
  const on = open();
  on.comment('brave', 'a');
  setCommentHighlights(on.editor.view, view({ shown: new Set(['a']) }));
  on.editor.commands.insertContentAt(on.find('Hello').from, 'Oh ');
  expect(drawn(on)).toEqual([{ id: 'a', text: 'brave', selected: false }]);
});

test('follows its text when the thread arrives after the highlights were set', () => {
  const on = open();
  setCommentHighlights(on.editor.view, view({ shown: new Set(['a']) }));
  on.comment('world', 'a');
  expect(drawn(on)).toEqual([{ id: 'a', text: 'world', selected: false }]);
});

test('threadsAt gives the shortest first, and only shown threads', () => {
  const on = open();
  on.comment('brave new', 'long');
  on.comment('brave', 'short');
  on.comment('rav', 'hidden');
  setCommentHighlights(on.editor.view, view({ shown: new Set(['long', 'short']) }));
  const { from } = on.find('ave');
  expect(threadsAt(on.editor.state, from)).toEqual(['short', 'long']);
  expect(threadsAt(on.editor.state, on.find('new').from)).toEqual(['long']);
  expect(threadsAt(on.editor.state, on.find('world').from)).toEqual([]);
});
