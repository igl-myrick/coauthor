import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { avatarColor } from '../people/avatar-color';
import { testDatabase } from '../test/render-app';
import { putDocument, putGrant } from '../test/seed';
import { usePresencePeople } from './use-presence-people';

let db: LocalDatabase;
let documentId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  documentId = (await putDocument(db)).id;
});

afterEach(async () => {
  await db.delete();
});

async function profile(id: Uuid, displayName: string) {
  await db.profiles.put({
    id,
    displayName,
    email: null,
    avatarUrl: null,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    changeSeq: 1,
    deletedAt: null,
  });
}

test('a collaborator is described by name and their avatar color', async () => {
  const ada = uuidv7();
  await putGrant(db, documentId, ada, 'editor');
  await profile(ada, 'Ada Lovelace');
  const { result } = renderHook(() => usePresencePeople(db, documentId));
  await waitFor(() => {
    expect(result.current.describe(ada)).toEqual({ name: 'Ada Lovelace', color: avatarColor(ada) });
  });
  expect(result.current.people.get(ada)).toMatchObject({ id: ada, displayName: 'Ada Lovelace' });
});

test('someone this device has no profile for is Unknown user, in gray', async () => {
  const { result } = renderHook(() => usePresencePeople(db, documentId));
  expect(result.current.describe(uuidv7())).toEqual({ name: 'Unknown user', color: 'gray' });
  const stranger = uuidv7();
  await putGrant(db, documentId, stranger, 'viewer');
  await waitFor(() => {
    expect(result.current.people.has(stranger)).toBe(true);
  });
  expect(result.current.describe(stranger)).toEqual({ name: 'Unknown user', color: 'gray' });
  expect(result.current.people.get(stranger)).toBeNull();
});

test('describe changes identity when a profile arrives', async () => {
  const bo = uuidv7();
  await putGrant(db, documentId, bo, 'editor');
  const { result } = renderHook(() => usePresencePeople(db, documentId));
  await waitFor(() => {
    expect(result.current.people.has(bo)).toBe(true);
  });
  const before = result.current.describe;
  await profile(bo, 'Bo');
  await waitFor(() => {
    expect(result.current.describe).not.toBe(before);
  });
  expect(result.current.describe(bo).name).toBe('Bo');
});
