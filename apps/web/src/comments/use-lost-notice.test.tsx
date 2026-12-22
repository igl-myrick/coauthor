import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  device,
  newUndoStep,
  send,
  syncAll,
  THREE_LINES,
  type Device,
} from '@coauthor/editor/testing';
import { LOST_NOTICE_MS, useLostNotice } from './use-lost-notice';

const devices: Device[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const opened of devices.splice(0)) opened.destroy();
});

function open(options?: Parameters<typeof device>[0]): Device {
  const opened = device(options);
  devices.push(opened);
  return opened;
}

/** A device with threads on `phrases`, and the notice it shows. */
function setup(phrases: string[] = ['brave']) {
  const on = open({ content: THREE_LINES });
  phrases.forEach((phrase, index) => on.comment(phrase, `t${index}`));
  newUndoStep(on);
  const hook = renderHook(() => useLostNotice(on.editor));
  return { on, hook };
}

test('deleting a thread’s text shows the notice', () => {
  const { on, hook } = setup();
  expect(hook.result.current).toBeNull();
  act(() => {
    on.editor.commands.deleteRange(on.find('brave'));
  });
  expect(hook.result.current?.count).toBe(1);
});

test('one edit that detaches three threads counts three', () => {
  const { on, hook } = setup(['First', 'brave', 'Last']);
  act(() => {
    on.editor.commands.deleteRange({ from: 0, to: on.editor.state.doc.content.size });
  });
  expect(hook.result.current?.count).toBe(3);
});

test('Undo brings back the text and the highlight, and the notice goes', () => {
  const { on, hook } = setup();
  act(() => {
    on.editor.commands.deleteRange(on.find('brave'));
  });
  expect(on.shows('t0')).toBe('detached');
  act(() => {
    hook.result.current?.undo();
  });
  expect(on.shows('t0')).toBe('brave');
  expect(hook.result.current).toBeNull();
});

test('typing again ends it; someone else’s typing doesn’t', () => {
  const { on, hook } = setup();
  const other = open();
  syncAll([on, other]);
  act(() => {
    on.editor.commands.deleteRange(on.find('brave'));
  });
  act(() => {
    other.editor.commands.insertContentAt(1, 'Y');
    send('content', other, on);
  });
  expect(hook.result.current?.count).toBe(1);
  act(() => {
    on.editor.commands.insertContentAt(1, 'X');
  });
  expect(hook.result.current).toBeNull();
});

test('it goes after 8 seconds', () => {
  const { on, hook } = setup();
  vi.useFakeTimers();
  act(() => {
    on.editor.commands.deleteRange(on.find('brave'));
  });
  expect(LOST_NOTICE_MS).toBe(8000);
  act(() => {
    vi.advanceTimersByTime(LOST_NOTICE_MS - 1);
  });
  expect(hook.result.current).not.toBeNull();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(hook.result.current).toBeNull();
});

test('nothing for someone else’s deletion', () => {
  const { on, hook } = setup();
  const other = open();
  syncAll([on, other]);
  act(() => {
    other.editor.commands.deleteRange(other.find('brave'));
    send('content', other, on);
  });
  expect(on.shows('t0')).toBe('detached');
  expect(hook.result.current).toBeNull();
});

test('an undo that detaches a thread shows it, and its Undo redoes', () => {
  const on = open({ content: THREE_LINES });
  newUndoStep(on);
  on.editor.commands.insertContentAt(1, 'Fresh ');
  newUndoStep(on);
  on.comment('Fresh', 'fresh');
  const hook = renderHook(() => useLostNotice(on.editor));
  act(() => {
    on.editor.commands.undo();
  });
  expect(on.shows('fresh')).toBe('detached');
  expect(hook.result.current?.count).toBe(1);
  act(() => {
    hook.result.current?.undo();
  });
  expect(on.shows('fresh')).toBe('Fresh');
  expect(hook.result.current).toBeNull();
});

test('typing over threads’ text counts every thread it detaches, in whichever step', () => {
  const { on, hook } = setup(['Hello', 'brave']);
  act(() => {
    const { from } = on.find('Hello');
    const { to } = on.find('brave');
    on.editor.chain().setTextSelection({ from, to }).insertContent('b').run();
  });
  expect(on.shows('t0')).toBe('detached');
  expect(on.shows('t1')).toBe('detached');
  expect(hook.result.current?.count).toBe(2);
});

test('typing over a thread’s text shows the notice (the tracker detaches it a step later)', () => {
  const { on, hook } = setup();
  act(() => {
    on.editor.chain().setTextSelection(on.find('brave')).insertContent('b').run();
  });
  expect(on.shows('t0')).toBe('detached');
  expect(hook.result.current?.count).toBe(1);
});
