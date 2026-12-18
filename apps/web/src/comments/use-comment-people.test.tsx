import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { useCommentPeople } from './use-comment-people';

let db: LocalDatabase;

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await db.delete();
});

async function profile(id: Uuid, displayName: string, deletedAt: string | null = null) {
  await db.profiles.put({
    id,
    displayName,
    email: null,
    avatarUrl: null,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    changeSeq: 1,
    deletedAt,
  });
}

test('names authors from the profiles here, with or without access to the document', async () => {
  // No grant at all: a former collaborator keeps their profile on this device.
  const ada = uuidv7();
  await profile(ada, 'Ada');
  const { result } = renderHook(() => useCommentPeople(db, [ada]));
  await waitFor(() => {
    expect(result.current.get(ada)).toMatchObject({ id: ada, displayName: 'Ada' });
  });
});

test('a missing or deleted profile is null, for Unknown user', async () => {
  const gone = uuidv7();
  const missing = uuidv7();
  await profile(gone, 'Gone', '2026-12-02T00:00:00.000Z');
  const { result } = renderHook(() => useCommentPeople(db, [gone, missing]));
  await waitFor(() => {
    expect(result.current.size).toBe(2);
  });
  expect(result.current.get(gone)).toBeNull();
  expect(result.current.get(missing)).toBeNull();
});

test('an author ID that is not a UUID is Unknown user, not an error', async () => {
  const { result } = renderHook(() => useCommentPeople(db, ['not-a-uuid']));
  await waitFor(() => {
    expect(result.current.get('not-a-uuid')).toBeNull();
  });
});
