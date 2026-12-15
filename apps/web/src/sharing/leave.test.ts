import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeContentManager } from '../test/fake-content';
import { testDatabase } from '../test/render-app';
import { leaveAndGo } from './leave';

let db: LocalDatabase;
let userId: Uuid;
let documentId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  documentId = await createDocument(db, { title: 'Notes' });
  // Shared with this user by someone else: this user is an editor.
  await db.accessGrants.update(['document', documentId, 'user', userId], { role: 'editor' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

test('leaves in order', async () => {
  const content = fakeContentManager(db);
  content.manager.acquire(documentId, userId);
  const order: string[] = [];
  await leaveAndGo({
    db,
    content: content.manager,
    documentId,
    goHome: () => {
      order.push(
        `home before discard: ${String(!content.calls.includes(`discard:${documentId}`))}`,
      );
      return Promise.resolve();
    },
  });
  expect(order).toEqual(['home before discard: true']);
  expect(content.calls).toContain(`discard:${documentId}`);
  expect(await db.documents.get(documentId)).toBeUndefined();
});

test('queues grant.leave', async () => {
  const content = fakeContentManager(db);
  await leaveAndGo({ db, content: content.manager, documentId, goHome: () => Promise.resolve() });
  const last = (await db.outbox.orderBy('createdAt').toArray()).at(-1);
  expect(last?.op).toBe('grant.leave');
  expect(last?.op === 'grant.leave' && last.payload.resourceId).toBe(documentId);
});

test('a failed leave keeps the document', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const content = fakeContentManager(db);
  await db.syncMeta.delete('userId');
  await expect(
    leaveAndGo({ db, content: content.manager, documentId, goHome: () => Promise.resolve() }),
  ).resolves.toBeUndefined();
  expect(await db.documents.get(documentId)).toBeDefined();
  expect(warn).toHaveBeenCalled();
});

test('if going home fails, nothing is left or discarded', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const content = fakeContentManager(db);
  content.manager.acquire(documentId, userId);
  await expect(
    leaveAndGo({
      db,
      content: content.manager,
      documentId,
      goHome: () => Promise.reject(new Error('navigation failed')),
    }),
  ).resolves.toBeUndefined();
  expect(content.calls).not.toContain(`discard:${documentId}`);
  expect(await db.documents.get(documentId)).toBeDefined();
  expect((await db.outbox.toArray()).some((entry) => entry.op === 'grant.leave')).toBe(false);
  expect(warn).toHaveBeenCalled();
});
