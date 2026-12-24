import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import { afterEach, expect, test } from 'vitest';
import { fakeContentManager } from './fake-content';
import { testDatabase } from './render-app';

const db = testDatabase();

afterEach(async () => {
  await db.delete();
});

test('the fake observes and discards held documents', () => {
  const content = fakeContentManager(db);
  const documentId = uuidv7();
  const userId = uuidv7();
  expect(content.manager.observe(documentId, userId)).toBeNull();

  content.manager.acquire(documentId, userId);
  const watch = content.manager.observe(documentId, userId);
  if (watch === null) throw new Error('not observed');
  const seen: unknown[] = [];
  watch.subscribe(() => seen.push(watch.getState()));
  const offline = { kind: 'offline' } as const;
  content.setState(documentId, offline);
  expect(watch.getState()).toEqual(offline);
  expect(watch.getCommentsState()).toEqual(offline);
  content.setCommentsState(documentId, { kind: 'paused' });
  expect(watch.getCommentsState()).toEqual({ kind: 'paused' });
  expect(watch.getState()).toEqual(offline);
  expect(content.manager.observe(documentId, uuidv7())).toBeNull();

  content.manager.discard(documentId);
  expect(content.manager.observe(documentId, userId)).toBeNull();
  expect(watch.getState()).toBeNull();
  expect(watch.getCommentsState()).toBeNull();
  expect(seen.at(-1)).toBeNull();
  expect(content.calls).toContain(`discard:${documentId}`);
});

test('the fake records an upload and finishes it', async () => {
  const content = fakeContentManager(db);
  const documentId = uuidv7();
  expect(await content.manager.uploadInBackground(documentId, uuidv7())).toEqual({
    kind: 'finished',
    refused: [],
  });
  expect(content.calls).toEqual([`upload:${documentId}`]);
});
