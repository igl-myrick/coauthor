import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, type DocumentRecord, type LocalDatabase } from '@coauthor/sync';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import {
  putDocument,
  putGrant,
  putRefusedEdits,
  putRejectedChange,
  putRejectedRename,
} from '../test/seed';
import { useNotSaved, useRefusedEdits, useRejectedChanges } from './use-rejected-changes';

let db: LocalDatabase;
let document: DocumentRecord;

beforeEach(async () => {
  db = testDatabase();
  document = await putDocument(db);
});

afterEach(async () => {
  await db.delete();
});

const at = (minute: number) => `2026-12-16T09:0${minute}:00.000Z`;

async function read() {
  const { result } = renderHook(() => useRejectedChanges(db, document.id));
  await waitFor(() => {
    expect(result.current).toBeDefined();
  });
  return result.current!;
}

test('lists them oldest first, whatever their IDs', async () => {
  const third = await putRejectedRename(db, document.id, 'C', at(3));
  const first = await putRejectedRename(db, document.id, 'A', at(1));
  const second = await putRejectedRename(db, document.id, 'B', at(2));
  await putRejectedRename(db, uuidv7(), 'Another document', at(0));

  const { mutationIds, words } = await read();

  expect(mutationIds).toEqual([first, second, third]);
  expect(words.map((line) => /"(.*)"/.exec(line.what)?.[1])).toEqual(['A', 'B', 'C']);
});

test("a rename's reason follows the role", async () => {
  await putRejectedRename(db, document.id, 'A');
  const { result } = renderHook(() => useRejectedChanges(db, document.id));
  const why = () => result.current?.words.map((line) => line.why);
  // Nobody is recorded as signed in, so no role is known.
  await waitFor(() => {
    expect(why()).toEqual(["Your role didn't allow it at the time."]);
  });

  const userId = uuidv7();
  await bindUser(db, userId);
  await putGrant(db, document.id, userId, 'viewer');
  await waitFor(() => {
    expect(why()).toEqual(['Your role was changed to viewer.']);
  });
  await putGrant(db, document.id, userId, 'editor');
  await waitFor(() => {
    expect(why()).toEqual(["Your role didn't allow it at the time."]);
  });
});

test('shows equal words once, and covers every change', async () => {
  const star = (starred: boolean, minute: number) =>
    putRejectedChange(db, document.id, {
      op: 'userState.set',
      payload: { documentId: document.id, starred, starredChangedAt: at(minute) },
      reason: 'trashed',
      changedAt: at(minute),
    });
  const ids = [await star(true, 1), await star(false, 2), await star(true, 3)];

  const { mutationIds, words } = await read();

  expect(mutationIds).toEqual(ids);
  expect(words.map((line) => line.what)).toEqual([
    "Couldn't star this document.",
    "Couldn't unstar this document.",
  ]);
});

test('names people by their profile, else as someone added or unknown', async () => {
  const [ben, gone, added, unknown] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  const profile = {
    displayName: 'Ben Ito',
    email: 'ben@example.com',
    avatarUrl: null,
    createdAt: at(0),
    updatedAt: at(0),
    changeSeq: 1,
  };
  await db.profiles.bulkPut([
    { ...profile, id: ben, deletedAt: null },
    { ...profile, id: gone, deletedAt: at(0) },
  ]);
  const share = (principalId: Uuid, minute: number) =>
    putRejectedChange(db, document.id, {
      op: 'grant.set',
      payload: { id: uuidv7(), resourceId: document.id, principalId, role: 'editor' },
      reason: 'forbidden',
      changedAt: at(minute),
    });
  await share(ben, 1);
  await share(gone, 2);
  await share(added, 3);
  await putRejectedChange(db, document.id, {
    op: 'grant.revoke',
    payload: { resourceId: document.id, principalId: unknown },
    reason: 'forbidden',
    changedAt: at(4),
  });
  await putRejectedChange(db, document.id, {
    op: 'grant.transferOwnership',
    payload: { resourceId: document.id, toPrincipalId: ben },
    reason: 'forbidden',
    changedAt: at(5),
  });

  expect((await read()).words.map((line) => line.what)).toEqual([
    "Couldn't give Ben Ito the editor role.",
    "Couldn't give Unknown user the editor role.",
    "Couldn't give someone you added the editor role.",
    "Couldn't revoke Unknown user's access.",
    "Couldn't make Ben Ito the owner.",
  ]);
});

test('useNotSaved: a rejected create, rejected changes, or nothing', async () => {
  const { result, rerender } = renderHook(({ row }) => useNotSaved(db, row), {
    initialProps: { row: document },
  });
  expect(result.current).toBeNull();

  await putRejectedRename(db, document.id, 'Mine');
  await waitFor(() => {
    expect(result.current).toBe('changes');
  });
  rerender({ row: { ...document, syncState: 'conflict', version: 0 } });
  expect(result.current).toBe('create');
  // A conflict an old version of the app left is not a rejected create.
  rerender({ row: { ...document, syncState: 'conflict', version: 3 } });
  expect(result.current).toBe('changes');

  await db.rejectedChanges.clear();
  await waitFor(() => {
    expect(result.current).toBeNull();
  });
});

test('useNotSaved: refused edits alone are changes', async () => {
  const { result, rerender } = renderHook(({ row }) => useNotSaved(db, row), {
    initialProps: { row: document },
  });
  await putRefusedEdits(db, uuidv7());
  const { id } = await putRefusedEdits(db, document.id);
  await waitFor(() => {
    expect(result.current).toBe('changes');
  });
  rerender({ row: { ...document, syncState: 'conflict', version: 0 } });
  expect(result.current).toBe('create');
  rerender({ row: document });

  // The other document's are still there.
  await db.refusedEdits.delete(id);
  await waitFor(() => {
    expect(result.current).toBeNull();
  });
});

test("useRefusedEdits: the document's own, oldest first, whatever their IDs", async () => {
  const third = await putRefusedEdits(db, document.id, { refusedAt: at(3) });
  const first = await putRefusedEdits(db, document.id, { refusedAt: at(1) });
  const second = await putRefusedEdits(db, document.id, { refusedAt: at(2) });
  await putRefusedEdits(db, uuidv7(), { refusedAt: at(0) });

  const { result } = renderHook(() => useRefusedEdits(db, document.id));
  await waitFor(() => {
    expect(result.current).toBeDefined();
  });
  expect(result.current!.map((edits) => edits.id)).toEqual([first.id, second.id, third.id]);
});
