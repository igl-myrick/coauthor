import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeContentManager } from '../test/fake-content';
import { testDatabase } from '../test/render-app';
import { discardAndGo } from './discard';

let db: LocalDatabase;
let documentId: Uuid;
let order: string[];

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
  documentId = await createDocument(db, { title: 'Plan' });
  await db.outbox.clear();
  await db.documents.update(documentId, { syncState: 'conflict', conflictReason: 'invalid' });
  order = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

function go(goHome: () => Promise<void> = () => Promise.resolve()) {
  const { manager } = fakeContentManager(db);
  const remove = db.documents.delete.bind(db.documents);
  vi.spyOn(db.documents, 'delete').mockImplementation(((id: Uuid) => {
    order.push('delete');
    return remove(id);
  }));
  return discardAndGo({
    db,
    content: {
      discard: (id) => {
        order.push('close');
        manager.discard(id);
      },
    },
    documentId,
    title: 'Plan',
    goHome: () => {
      order.push('home');
      return goHome();
    },
    announce: (text) => {
      order.push(text);
    },
  });
}

test('goes home, closes the content, discards, then says so', async () => {
  await go();
  expect(order).toEqual(['home', 'close', 'delete', 'Discarded "Plan"']);
  expect(await db.documents.get(documentId)).toBeUndefined();
});

test('if going home fails, nothing else happens', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await expect(go(() => Promise.reject(new Error('navigation failed')))).resolves.toBeUndefined();
  expect(order).toEqual(['home']);
  expect(await db.documents.get(documentId)).toBeDefined();
  expect(warn).toHaveBeenCalled();
});

test('a failed discard keeps the document and says nothing', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await db.syncMeta.delete('userId');
  await expect(go()).resolves.toBeUndefined();
  expect(order).toEqual(['home', 'close']);
  expect(await db.documents.get(documentId)).toBeDefined();
  expect(warn).toHaveBeenCalled();
});

test('a document whose create succeeded meanwhile is left alone', async () => {
  await go(async () => {
    await db.documents.update(documentId, { syncState: 'synced', version: 1 });
  });
  expect(order).toEqual(['home']);
  expect(await db.documents.get(documentId)).toBeDefined();
});
