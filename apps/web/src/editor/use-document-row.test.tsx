import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { putDocument } from '../test/seed';
import { useDocumentRow } from './use-document-row';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

test('is the row, null when missing, and undefined while loading', async () => {
  const row = await putDocument(db, { title: 'First' });
  const { result, rerender } = renderHook(({ id }) => useDocumentRow(db, id), {
    initialProps: { id: row.id },
  });
  expect(result.current).toBeUndefined();
  await waitFor(() => {
    expect(result.current?.title).toBe('First');
  });

  rerender({ id: uuidv7() });
  // The previous document's row is never handed out for the new ID.
  expect(result.current).toBeUndefined();
  await waitFor(() => {
    expect(result.current).toBeNull();
  });
});
