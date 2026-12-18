import { addReply, createThread, readThreads } from '@coauthor/editor/comments';
import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { useThreads } from './use-threads';

const start = (doc: Y.Doc, id: string) =>
  createThread(doc, {
    id,
    commentId: `${id}-1`,
    authorId: 'ana',
    body: 'Hi',
    anchor: [1, 0, 1],
    quote: 'q',
  });

test('no doc, no threads', () => {
  const { result } = renderHook(() => useThreads(null));
  expect(result.current).toEqual([]);
});

test('follows the doc, also for changes from elsewhere', () => {
  const doc = new Y.Doc();
  start(doc, 'a');
  const { result } = renderHook(() => useThreads(doc));
  expect(result.current.map(({ id }) => id)).toEqual(['a']);
  const elsewhere = new Y.Doc();
  Y.applyUpdate(elsewhere, Y.encodeStateAsUpdate(doc));
  addReply(elsewhere, 'a', { id: 'r', authorId: 'ben', body: 'Yes' });
  act(() => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(elsewhere), 'remote');
  });
  expect(result.current[0]?.comments.map(({ id }) => id)).toEqual(['a-1', 'r']);
});

test('the same list while nothing changes', () => {
  const doc = new Y.Doc();
  start(doc, 'a');
  const { result, rerender } = renderHook(() => useThreads(doc));
  const first = result.current;
  rerender();
  expect(result.current).toBe(first);
  expect(first).toEqual(readThreads(doc));
});
