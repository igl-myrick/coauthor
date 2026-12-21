import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachPersistence } from '@coauthor/editor/persistence';
import { uuidv7 } from '@coauthor/shared';
import * as Y from 'yjs';
import { createLocalDatabase, type LocalDatabase } from './database';
import {
  createDocument,
  renameDocument,
  restoreDocument,
  setAllowCopies,
  trashDocument,
} from './documents';
import { DocumentNotFoundError, NotSignedInError } from './errors';
import { outboxEntries, seedDocument, signIn } from './testing';

const NOW = '2026-12-06T10:00:00.000Z';
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let db: LocalDatabase;
let userId: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
});

afterEach(async () => {
  vi.useRealTimers();
  await db.delete();
});

describe('createDocument', () => {
  it('stores the document, its owner grant and one entry', async () => {
    const id = await createDocument(db, { title: 'Plan' });

    expect(id).toMatch(UUIDV7);
    expect(await db.documents.get(id)).toEqual({
      id,
      title: 'Plan',
      allowCopies: true,
      createdAt: NOW,
      updatedAt: NOW,
      contentEditedAt: null,
      deletedAt: null,
      deletedBy: null,
      purgedAt: null,
      version: 0,
      changeSeq: null,
      syncState: 'pending',
    });

    const grants = await db.accessGrants.toArray();
    expect(grants).toHaveLength(1);
    const grant = grants[0]!;
    expect(grant.id).toMatch(UUIDV7);
    expect(grant).toEqual({
      id: grant.id,
      resourceType: 'document',
      resourceId: id,
      principalType: 'user',
      principalId: userId,
      role: 'owner',
      sourceLinkId: null,
      grantedBy: userId,
      createdAt: NOW,
      updatedAt: NOW,
      revokedAt: null,
      version: 0,
      changeSeq: null,
      syncState: 'pending',
    });

    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'document.create',
      entity: 'document',
      entityId: id,
      payload: { id, title: 'Plan', allowCopies: true, ownerGrantId: grant.id },
      baseVersion: null,
      attempts: 0,
    });
    expect(await db.contents.get(id)).toBeUndefined();
  });

  it('saves given content with the row', async () => {
    const content = new Y.Doc();
    content.getText('t').insert(0, 'hello');
    const id = await createDocument(db, { title: 'Copy of Plan', content });

    const doc = new Y.Doc();
    const handle = attachPersistence(db, doc, id);
    await handle.whenSynced;
    await handle.detach();
    expect(doc.getText('t').toJSON()).toBe('hello');
    expect(await db.documents.get(id)).toMatchObject({ title: 'Copy of Plan', allowCopies: true });
    expect(await db.outbox.count()).toBe(1);
  });

  it('keeps neither the row nor the content when the create fails', async () => {
    const content = new Y.Doc();
    content.getText('t').insert(0, 'hello');
    db.outbox.hook('creating', () => {
      throw new Error('full');
    });

    await expect(createDocument(db, { title: 'X', content })).rejects.toThrow('full');
    expect(await db.documents.count()).toBe(0);
    expect(await db.contents.count()).toBe(0);
  });

  it('keeps allowCopies false', async () => {
    const id = await createDocument(db, { title: 'Plan', allowCopies: false });

    expect((await db.documents.get(id))?.allowCopies).toBe(false);
    expect((await outboxEntries(db))[0]?.payload).toMatchObject({ allowCopies: false });
  });

  it('throws NotSignedInError when signed out', async () => {
    await db.syncMeta.delete('userId');

    await expect(createDocument(db, { title: 'Plan' })).rejects.toBeInstanceOf(NotSignedInError);
    expect(await db.documents.count()).toBe(0);
    expect(await db.accessGrants.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('writes nothing when the outbox write fails', async () => {
    db.outbox.hook('creating', () => {
      throw new Error('full');
    });

    await expect(createDocument(db, { title: 'Plan' })).rejects.toThrow('full');
    expect(await db.documents.count()).toBe(0);
    expect(await db.accessGrants.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('document updates', () => {
  it('renameDocument sets the title and sends baseVersion', async () => {
    const doc = await seedDocument(db);

    await renameDocument(db, doc.id, 'Renamed');

    expect(await db.documents.get(doc.id)).toEqual({
      ...doc,
      title: 'Renamed',
      updatedAt: NOW,
      syncState: 'pending',
    });
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'document.update',
      entity: 'document',
      entityId: doc.id,
      payload: { id: doc.id, patch: { title: 'Renamed' } },
      baseVersion: 3,
    });
  });

  it('setAllowCopies then renameDocument send one patch', async () => {
    const doc = await seedDocument(db);

    await setAllowCopies(db, doc.id, false);
    await renameDocument(db, doc.id, 'Renamed');

    expect(await db.documents.get(doc.id)).toMatchObject({
      title: 'Renamed',
      allowCopies: false,
    });
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.payload).toEqual({
      id: doc.id,
      patch: { allowCopies: false, title: 'Renamed' },
    });
  });

  it('trashDocument sets deletedAt and deletedBy, and restoreDocument clears them', async () => {
    const doc = await seedDocument(db);

    await trashDocument(db, doc.id);
    expect(await db.documents.get(doc.id)).toMatchObject({
      deletedAt: NOW,
      deletedBy: userId,
      updatedAt: NOW,
      syncState: 'pending',
    });

    await restoreDocument(db, doc.id);
    expect(await db.documents.get(doc.id)).toMatchObject({
      deletedAt: null,
      deletedBy: null,
      syncState: 'pending',
    });

    const entries = await outboxEntries(db);
    expect(entries.map((e) => [e.op, e.entity, e.entityId, e.payload, e.baseVersion])).toEqual([
      ['document.trash', 'document', doc.id, { id: doc.id }, 3],
      ['document.restore', 'document', doc.id, { id: doc.id }, 3],
    ]);
  });

  it('keeps a rejected create in conflict', async () => {
    const conflict = { syncState: 'conflict', conflictReason: 'invalid' } as const;
    const doc = await seedDocument(db, { ...conflict, version: 0 });

    await renameDocument(db, doc.id, 'Renamed');

    expect(await db.documents.get(doc.id)).toMatchObject({ title: 'Renamed', ...conflict });
    expect(await db.outbox.count()).toBe(1);
  });

  it('clears a conflict left on a document the server has', async () => {
    const doc = await seedDocument(db, { syncState: 'conflict', conflictReason: 'forbidden' });

    await renameDocument(db, doc.id, 'Renamed');

    const row = await db.documents.get(doc.id);
    expect(row).toMatchObject({ title: 'Renamed', syncState: 'pending' });
    expect(row).not.toHaveProperty('conflictReason');
  });

  it.each([
    ['renameDocument', (id: string) => renameDocument(db, id, 'X')],
    ['setAllowCopies', (id: string) => setAllowCopies(db, id, false)],
    ['trashDocument', (id: string) => trashDocument(db, id)],
    ['restoreDocument', (id: string) => restoreDocument(db, id)],
  ])('%s throws DocumentNotFoundError and writes nothing', async (_, call) => {
    await seedDocument(db);
    const before = await db.documents.toArray();

    await expect(call(uuidv7())).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await db.documents.toArray()).toEqual(before);
    expect(await db.outbox.count()).toBe(0);
  });
});
