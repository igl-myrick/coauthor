import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { device, THREE_LINES, type Device } from '../test/comment-devices';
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
