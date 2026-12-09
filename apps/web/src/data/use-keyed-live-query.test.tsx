import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { putDocument } from '../test/seed';
import { useKeyedLiveQuery } from './use-keyed-live-query';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

function useTitle(id: string): string | null | undefined {
  return useKeyedLiveQuery(id, async () => (await db.documents.get(id))?.title ?? null, [db]);
}

test("never hands out the previous key's result while the new query runs", async () => {
  const first = await putDocument(db, { title: 'First' });
  const second = await putDocument(db, { title: 'Second' });
  const { result, rerender } = renderHook(({ id }) => useTitle(id), {
    initialProps: { id: first.id },
  });
  expect(result.current).toBeUndefined();
  await waitFor(() => {
    expect(result.current).toBe('First');
  });

  rerender({ id: second.id });
  // Synchronously after the switch, before the new query has answered.
  expect(result.current).toBeUndefined();
  await waitFor(() => {
    expect(result.current).toBe('Second');
  });
});

test('follows changes to the data for the same key', async () => {
  const row = await putDocument(db, { title: 'Before' });
  const { result } = renderHook(() => useTitle(row.id));
  await waitFor(() => {
    expect(result.current).toBe('Before');
  });

  await act(() => db.documents.update(row.id, { title: 'After' }));
  await waitFor(() => {
    expect(result.current).toBe('After');
  });
});

test('a query that finds nothing is null, not loading', async () => {
  const missing = uuidv7();
  const { result } = renderHook(() => useTitle(missing));
  await waitFor(() => {
    expect(result.current).toBeNull();
  });
});
