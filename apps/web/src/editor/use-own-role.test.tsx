import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { putGrant } from '../test/seed';
import { useOwnRole } from './use-own-role';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
});

afterEach(async () => {
  await db.delete();
});

async function settledRole(documentId: Uuid) {
  const hook = renderHook(() => useOwnRole(db, documentId, userId));
  await waitFor(() => {
    expect(hook.result.current).not.toBeUndefined();
  });
  return hook;
}

test('is the owner of a document created here', async () => {
  const documentId = await createDocument(db, { title: '' });
  const { result } = await settledRole(documentId);
  expect(result.current).toBe('owner');
});

test("is the role of this user's grant", async () => {
  const documentId = uuidv7();
  await putGrant(db, documentId, userId, 'viewer');
  const { result } = await settledRole(documentId);
  expect(result.current).toBe('viewer');
});

test('is null without a grant', async () => {
  const { result } = await settledRole(uuidv7());
  expect(result.current).toBeNull();
});

test('is null when the grant is revoked', async () => {
  const documentId = uuidv7();
  await putGrant(db, documentId, userId, 'editor', '2026-12-02T09:00:00.000Z');
  const { result } = await settledRole(documentId);
  expect(result.current).toBeNull();
});

test("ignores another user's grant", async () => {
  const documentId = uuidv7();
  await putGrant(db, documentId, uuidv7(), 'editor');
  const { result } = await settledRole(documentId);
  expect(result.current).toBeNull();
});

test('follows a role change', async () => {
  const documentId = uuidv7();
  await putGrant(db, documentId, userId, 'editor');
  const { result } = await settledRole(documentId);
  expect(result.current).toBe('editor');

  await db.accessGrants.update(['document', documentId, 'user', userId], { role: 'viewer' });
  await waitFor(() => {
    expect(result.current).toBe('viewer');
  });
});

test("never hands out the previous document's role for a new document", async () => {
  const first = uuidv7();
  await putGrant(db, first, userId, 'owner');
  const { result, rerender } = renderHook(({ id }) => useOwnRole(db, id, userId), {
    initialProps: { id: first },
  });
  await waitFor(() => {
    expect(result.current).toBe('owner');
  });
  const seen: unknown[] = [];
  rerender({ id: uuidv7() });
  seen.push(result.current);
  await waitFor(() => {
    expect(result.current).toBeNull();
  });
  expect(seen).toEqual([undefined]);
});
