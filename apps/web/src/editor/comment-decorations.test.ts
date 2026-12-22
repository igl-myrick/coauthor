// Comment highlights drawn on the page (comments design, 4.10c). Tested here because they need
// an editor, so a DOM.
import {
  anchorFor,
  draftPlacement,
  setCommentHighlights,
  threadPlacements,
  threadsAt,
  trackDraft,
  type Draft,
  type HighlightView,
} from '@coauthor/editor/comments';
import { afterEach, describe, expect, test } from 'vitest';
import {
  device,
  forgetUndo,
  send,
  syncAll,
  THREE_LINES,
  type Device,
} from '../test/comment-devices';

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

/** Starts a new comment on the first `phrase`, as opening the composer does. */
function startDraft(on: Device, phrase: string): Draft {
  const anchor = anchorFor(on.editor.state, on.find(phrase));
  if (anchor === null) throw new Error(`"${phrase}" has no anchor`);
  const draft = { anchor, quoteLength: phrase.length };
  trackDraft(on.editor.view, draft);
  return draft;
}

const DRAFT = (text: string) => [{ id: 'preview', text, selected: false }];

describe('the text a new comment is about', () => {
  test('is drawn without a thread', () => {
    const on = open();
    startDraft(on, 'new world');
    expect(drawn(on)).toEqual(DRAFT('new world'));
    expect(on.editor.view.dom.querySelector('.comment-highlight-preview')).not.toBeNull();
  });

  test('is no longer drawn once the comment is posted or cancelled', () => {
    const on = open();
    startDraft(on, 'new world');
    trackDraft(on.editor.view, null);
    expect(drawn(on)).toEqual([]);
  });

  test('stays drawn through edits, when the highlights are drawn again', () => {
    const on = open();
    on.comment('brave', 'a');
    setCommentHighlights(on.editor.view, view({ shown: new Set(['a']) }));
    startDraft(on, 'new world');
    on.editor.commands.insertContentAt(1, 'Oh, ');
    // A thread arrives: new placements, with no change to the text, and the highlights are drawn
    // again.
    on.comment('Last', 'b');
    expect(drawn(on)).toEqual([{ id: 'a', text: 'brave', selected: false }, ...DRAFT('new world')]);
  });

  test.each([
    ['before it in its paragraph', 'Hello'],
    ['after it in its paragraph', 'world'],
    ['in another paragraph', 'Last'],
  ])('stays drawn when someone else types %s', (_where, phrase) => {
    const on = open();
    const other = device();
    devices.push(other);
    syncAll([on, other]);
    const draft = startDraft(on, 'brave');
    other.editor.commands.insertContentAt(other.find(phrase).from, 'X');
    send('content', other, on);
    expect(drawn(on)).toEqual(DRAFT('brave'));
    expect(draftPlacement(on.editor.state, draft)).toEqual(on.find('brave'));
  });

  test('is followed when its paragraph is split, and when that is undone', () => {
    const on = open();
    forgetUndo(on);
    const draft = startDraft(on, 'new world');
    on.editor.chain().setTextSelection(on.find('new').from).splitBlock().run();
    expect(draftPlacement(on.editor.state, draft)).toEqual(on.find('new world'));
    on.editor.commands.undo();
    expect(draftPlacement(on.editor.state, draft)).toEqual(on.find('new world'));
    expect(drawn(on)).toEqual(DRAFT('new world'));
  });

  test('is nowhere once deleted, and back when that is undone', () => {
    const on = open();
    forgetUndo(on);
    const draft = startDraft(on, 'brave');
    on.editor.commands.deleteRange(on.find('brave'));
    expect(draftPlacement(on.editor.state, draft)).toBeNull();
    expect(drawn(on)).toEqual([]);
    on.editor.commands.undo();
    expect(draftPlacement(on.editor.state, draft)).toEqual(on.find('brave'));
    expect(drawn(on)).toEqual(DRAFT('brave'));
  });

  test('can be asked for before it is tracked', () => {
    const on = open();
    const draft = startDraft(on, 'brave');
    trackDraft(on.editor.view, null);
    expect(draftPlacement(on.editor.state, draft)).toEqual(on.find('brave'));
  });

  test('leaves the threads’ placements as they are', () => {
    const on = open();
    on.comment('brave', 'a');
    const before = threadPlacements(on.editor.state);
    startDraft(on, 'Last');
    expect(threadPlacements(on.editor.state)).toBe(before);
  });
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
