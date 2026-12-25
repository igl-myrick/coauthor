import { readThreads, threadPlacements } from '@coauthor/editor/comments';
import type { Uuid } from '@coauthor/shared';
import { afterEach, expect, test } from 'vitest';
import { device, send, THREE_LINES, type Device } from '@coauthor/editor/testing';
import { draftFromSelection, postThread } from './start-comment';

const me = '00000000-0000-7000-8000-00000000000a' as Uuid;
const devices: Device[] = [];

afterEach(() => {
  for (const opened of devices.splice(0)) opened.destroy();
});

function open(content: string | object = THREE_LINES): Device {
  const opened = device({ content: content as string });
  devices.push(opened);
  return opened;
}

const selectText = (on: Device, from: string, to: string) => {
  on.editor.commands.setTextSelection({ from: on.find(from).from, to: on.find(to).to });
};

test('a selection across two paragraphs is quoted with a line break', () => {
  const on = open();
  selectText(on, 'line', 'Hello');
  expect(draftFromSelection(on.editor.state)).toMatchObject({
    quote: 'line\nHello',
    quoteLength: 10,
  });
});

test('a caret gives no draft', () => {
  const on = open();
  on.editor.commands.setTextSelection(on.find('brave').from);
  expect(draftFromSelection(on.editor.state)).toBeNull();
});

test('a selection of only a rule gives no draft', () => {
  const on = open('<p>Before</p><hr><p>After</p>');
  const { from } = on.find('After');
  // The rule, alone: the position before it to the one after.
  on.editor.commands.setNodeSelection(from - 2);
  expect(draftFromSelection(on.editor.state)).toBeNull();
});

test('posting starts a thread on the text', () => {
  const on = open();
  on.editor.commands.setTextSelection(on.find('brave'));
  const draft = draftFromSelection(on.editor.state);
  if (draft === null) throw new Error('no draft');
  const id = postThread(on.comments, on.editor.state, draft, 'Why brave?', me);
  expect(readThreads(on.comments).map((thread) => [thread.id, thread.quote])).toEqual([
    [id, 'brave'],
  ]);
  expect(on.shows(id ?? '')).toBe('brave');
});

test('posting after the text was deleted elsewhere makes a detached thread, and keeps it', () => {
  const on = open();
  const other = device();
  devices.push(other);
  send('content', on, other);
  on.editor.commands.setTextSelection(on.find('brave'));
  const draft = draftFromSelection(on.editor.state);
  if (draft === null) throw new Error('no draft');
  other.editor.commands.deleteRange(other.find('brave new'));
  send('content', other, on);
  const id = postThread(on.comments, on.editor.state, draft, 'Still here', me) ?? '';
  expect(threadPlacements(on.editor.state).get(id)).toEqual({ status: 'detached' });
  expect(readThreads(on.comments)[0]?.comments[0]?.body).toBe('Still here');
});
