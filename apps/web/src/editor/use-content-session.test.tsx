import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { useContentSession } from './use-content-session';

let db: LocalDatabase;

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await db.delete();
});

test('goes from loading to loaded', async () => {
  const id = uuidv7();
  const { result } = renderHook(() => useContentSession(db, id));
  expect(result.current.status).toBe('loading');
  await waitFor(() => {
    expect(result.current.status).toBe('loaded');
  });
});

test('unmounting closes the session', async () => {
  const id = uuidv7();
  const { result, unmount } = renderHook(() => useContentSession(db, id));
  await waitFor(() => {
    expect(result.current.status).toBe('loaded');
  });
  const state = result.current;
  if (state.status !== 'loaded') throw new Error('not loaded');
  unmount();
  expect(state.doc.isDestroyed).toBe(true);
});

test('a new document ID opens a new doc and closes the old one', async () => {
  const { result, rerender } = renderHook(({ id }) => useContentSession(db, id), {
    initialProps: { id: uuidv7() },
  });
  await waitFor(() => {
    expect(result.current.status).toBe('loaded');
  });
  const first = result.current;
  if (first.status !== 'loaded') throw new Error('not loaded');

  rerender({ id: uuidv7() });
  await waitFor(() => {
    const current = result.current;
    expect(current.status === 'loaded' && current.doc !== first.doc).toBe(true);
  });
  expect(first.doc.isDestroyed).toBe(true);
});

test('fails when the content cannot load', async () => {
  db.close();
  const id = uuidv7();
  const { result } = renderHook(() => useContentSession(db, id));
  await waitFor(() => {
    expect(result.current.status).toBe('failed');
  });
});
