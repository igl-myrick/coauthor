import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fakeContentManager } from '../test/fake-content';
import { testDatabase } from '../test/render-app';
import { useContentLease } from './use-content-lease';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(() => {
  db = testDatabase();
  userId = uuidv7();
});

afterEach(async () => {
  await db.delete();
});

test('goes from loading to loaded with the lease, waiting until the server answers', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId));
  expect(result.current.content.status).toBe('loading');
  expect(result.current.connection).toEqual({ kind: 'waiting' });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  expect(fake.calls).toEqual([`acquire:${id}`]);
});

test('the connection follows the lease', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId));
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });

  act(() => {
    fake.setState(id, { kind: 'refused', reason: 'trashed' });
  });
  expect(result.current.connection).toEqual({ kind: 'refused', reason: 'trashed' });
});

test('setOnServer reaches the lease', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId));
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  act(() => {
    result.current.setOnServer();
  });
  expect(fake.onServerCalls).toEqual([id]);
});

test('unmounting releases the lease', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result, unmount } = renderHook(() => useContentLease(fake.manager, id, userId));
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const state = result.current.content;
  if (state.status !== 'loaded') throw new Error('not loaded');

  unmount();

  expect(fake.calls).toEqual([`acquire:${id}`, `release:${id}`]);
  // The fake closes on the last release, as the manager does with nothing left to send.
  expect(state.doc.isDestroyed).toBe(true);
});

test('a new document ID acquires anew and releases the old one', async () => {
  const fake = fakeContentManager(db);
  const first = uuidv7();
  const second = uuidv7();
  const { result, rerender } = renderHook(({ id }) => useContentLease(fake.manager, id, userId), {
    initialProps: { id: first },
  });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const before = result.current.content;
  if (before.status !== 'loaded') throw new Error('not loaded');

  rerender({ id: second });
  expect(result.current.content.status).toBe('loading');
  await waitFor(() => {
    const current = result.current.content;
    expect(current.status === 'loaded' && current.doc !== before.doc).toBe(true);
  });
  expect(fake.calls).toEqual([`acquire:${first}`, `release:${first}`, `acquire:${second}`]);
});

test('fails when the content cannot load', async () => {
  const fake = fakeContentManager(db);
  db.close();
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId));
  await waitFor(() => {
    expect(result.current.content.status).toBe('failed');
  });
});

test('under StrictMode the double mount ends on one live lease with a live doc', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId), {
    wrapper: StrictMode,
  });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const state = result.current.content;
  if (state.status !== 'loaded') throw new Error('not loaded');
  expect(state.doc.isDestroyed).toBe(false);
  expect(fake.calls).toEqual([`acquire:${id}`, `release:${id}`, `acquire:${id}`]);
  act(() => {
    fake.setState(id, { kind: 'offline' });
  });
  expect(result.current.connection).toEqual({ kind: 'offline' });
});
