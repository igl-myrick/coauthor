import { act, renderHook } from '@testing-library/react';
import { readThreads } from '@coauthor/editor/comments';
import { afterEach, expect, test, vi } from 'vitest';
import { arrangeThreads } from './arrange-threads';
import { device, THREE_LINES, type Device } from '@coauthor/editor/testing';
import { usePlacements } from './use-placements';

let on: Device | undefined;

afterEach(() => {
  on?.destroy();
});

test('follows where threads are', () => {
  on = device({ content: THREE_LINES });
  const { result } = renderHook(() => usePlacements(on?.editor ?? null));
  expect(result.current.size).toBe(0);
  act(() => {
    on?.comment('brave');
  });
  expect(result.current.get('thread')).toMatchObject({ status: 'placed' });
  act(() => {
    on?.editor.commands.deleteRange(on.find('brave new'));
  });
  expect(result.current.get('thread')).toEqual({ status: 'detached' });
});

test('no editor, no placements', () => {
  const { result } = renderHook(() => usePlacements(null));
  expect(result.current.size).toBe(0);
});

test('typing that only shifts threads gives the same map, so nothing re-renders', () => {
  on = device({ content: THREE_LINES });
  const { result } = renderHook(() => usePlacements(on?.editor ?? null));
  act(() => {
    on?.comment('brave', 'a');
    on?.comment('Last', 'b');
  });
  const before = result.current;
  act(() => {
    on?.editor.commands.insertContentAt(on.find('Hello').from, 'Oh, ');
  });
  expect(result.current).toBe(before);
});

test('a thread changing status gives a new map', () => {
  on = device({ content: THREE_LINES });
  const { result } = renderHook(() => usePlacements(on?.editor ?? null));
  act(() => {
    on?.comment('brave', 'a');
    on?.comment('Last', 'b');
  });
  const before = result.current;
  act(() => {
    on?.editor.commands.deleteRange(on.find('brave'));
  });
  expect(result.current).not.toBe(before);
  expect(result.current.get('a')).toEqual({ status: 'detached' });
});

test('threads coming to start together give a new map, so the list puts the older first', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  on = device({ content: THREE_LINES });
  const { result } = renderHook(() => usePlacements(on?.editor ?? null));
  act(() => {
    on?.comment('new world', 'z');
    vi.advanceTimersByTime(1000);
    on?.comment('brave new', 'a');
  });
  vi.useRealTimers();
  const before = result.current;
  act(() => {
    // "a" now starts where "z" does.
    on?.editor.commands.deleteRange(on.find('brave '));
  });
  expect(result.current).not.toBe(before);
  const threads = on.comments.getMap('threads').size === 0 ? [] : readThreads(on.comments);
  const { open } = arrangeThreads({ threads, placements: result.current, contentError: false });
  expect(open.map(({ id }) => id)).toEqual(['z', 'a']);
});
