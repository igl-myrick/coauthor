import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { Dexie } from 'dexie';
import {
  CONTENT_STORES,
  CONTENT_UPLOAD_STORES,
  attachPersistence,
  clearPersistence,
  contentAddon,
  contentTables,
  waitingContent,
  type ContentDatabase,
} from '@coauthor/editor/persistence';
import {
  toCamelKeys,
  uuidv7,
  type AccessGrantRow,
  type DocumentRow,
  type DocumentUserStateRow,
  type ProfileRow,
} from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import type {
  AccessGrantRecord,
  DocumentRecord,
  DocumentUserStateRecord,
  OutboxEntry,
  ProfileRecord,
} from './records';

const T = '2026-12-04T12:00:00.000Z';

const documentRow = (id: string, deletedAt: string | null = null): DocumentRow => ({
  id,
  title: 'Notes',
  allow_copies: true,
  created_at: T,
  updated_at: T,
  content_edited_at: null,
  deleted_at: deletedAt,
  deleted_by: null,
  purged_at: null,
  version: 1,
  change_seq: 7,
});

const grantRow = (id: string, resourceId: string, principalId: string): AccessGrantRow => ({
  id,
  resource_type: 'document',
  resource_id: resourceId,
  principal_type: 'user',
  principal_id: principalId,
  role: 'editor',
  source_link_id: null,
  granted_by: null,
  created_at: T,
  updated_at: T,
  revoked_at: null,
  version: 1,
  change_seq: 8,
});

const synced = <R extends Record<string, unknown>>(row: R) => ({
  ...toCamelKeys(row),
  syncState: 'synced' as const,
});

let db: LocalDatabase;

beforeEach(() => {
  db = createLocalDatabase(`test-${uuidv7()}`);
});

afterEach(async () => {
  await db.delete();
});

type YDoc = Parameters<typeof attachPersistence>[1];

// `yjs` is not a dependency of this package, so a new Y.Doc comes from the class of the one
// `y-dexie` puts on a content row (under a key no test uses).
const newYDoc = async (): Promise<YDoc> => {
  const key = uuidv7();
  await db.contents.add({ key });
  const row = (await db.contents.get(key)) as unknown as { doc: YDoc };
  const YDocClass = row.doc.constructor as new () => YDoc;
  await db.contents.delete(key);
  return new YDocClass();
};

const schemaOf = (name: string) => {
  const { primKey, indexes } = db.table(name).schema;
  return [primKey.name, ...indexes.map((i) => i.name)];
};

describe('local database', () => {
  it('has the spec §5 stores', () => {
    expect(db.tables.map((t) => t.name).sort()).toEqual(
      [
        '$contents.doc_updates',
        'accessGrants',
        'contents',
        'contentBases',
        'contentUploads',
        'documentUserState',
        'documents',
        'outbox',
        'refusedEdits',
        'rejectedChanges',
        'profiles',
        'syncMeta',
      ].sort(),
    );
    expect(schemaOf('documents')).toEqual([
      'id',
      'changeSeq',
      'contentEditedAt',
      'deletedAt',
      'purgedAt',
      'syncState',
    ]);
    expect(schemaOf('accessGrants')).toEqual([
      '[resourceType+resourceId+principalType+principalId]',
      'id',
      '[resourceType+resourceId]',
      'principalId',
      'syncState',
    ]);
    expect(schemaOf('documentUserState')).toEqual([
      '[userId+documentId]',
      'userId',
      'lastOpenedAt',
      'syncState',
    ]);
    expect(schemaOf('profiles')).toEqual(['id']);
    expect(schemaOf('outbox')).toEqual(['mutationId', 'createdAt', '[entity+entityId+op]']);
    expect(schemaOf('syncMeta')).toEqual(['key']);
    expect(schemaOf('contents')).toEqual(['key']);
    expect(schemaOf('$contents.doc_updates')).toEqual(['i', 'k']);
    expect(schemaOf('contentUploads')).toEqual(['key']);
    expect(schemaOf('contentBases')).toEqual(['key']);
    expect(schemaOf('refusedEdits')).toEqual(['id', 'documentId']);
  });

  it('can be used as a content database', () => {
    expectTypeOf<LocalDatabase>().toExtend<ContentDatabase>();
  });

  it('clears content and metadata together', async () => {
    const id = uuidv7();
    await db.documents.put(synced(documentRow(id)));
    const doc = await newYDoc();
    const handle = attachPersistence(db, doc, id);
    await handle.whenSynced;
    doc.getText('t').insert(0, 'secret');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await handle.detach();

    const updateRows = () => db.table('$contents.doc_updates').where('k').equals(id).count();
    const rows = await updateRows();
    expect(rows).toBeGreaterThan(0);

    const clear = (abort: boolean) =>
      db.transaction('rw', [db.documents, ...contentTables(db)], async () => {
        await db.documents.delete(id);
        await clearPersistence(db, id);
        if (abort) throw new Error('abort');
      });

    await expect(clear(true)).rejects.toThrow('abort');
    expect(await db.documents.get(id)).toBeDefined();
    expect(await db.contents.get(id)).toBeDefined();
    expect(await updateRows()).toBe(rows);

    await clear(false);
    expect(await db.documents.get(id)).toBeUndefined();
    expect(await db.contents.get(id)).toBeUndefined();
    expect(await updateRows()).toBe(0);
  });

  it('has no starred or archived index', () => {
    const names = db.documentUserState.schema.indexes.map((i) => i.name);
    expect(names).not.toContain('starred');
    expect(names).not.toContain('archived');
  });

  it('round-trips each record', async () => {
    const docId = uuidv7();
    const userId = uuidv7();
    const document: DocumentRecord = synced(documentRow(docId));
    const grant: AccessGrantRecord = synced(grantRow(uuidv7(), docId, userId));
    const stateRow: DocumentUserStateRow = {
      user_id: userId,
      document_id: docId,
      starred: true,
      starred_changed_at: T,
      archived: false,
      archived_changed_at: null,
      last_opened_at: T,
      change_seq: 9,
    };
    const state: DocumentUserStateRecord = synced(stateRow);
    const profileRow: ProfileRow = {
      id: userId,
      display_name: 'Ada',
      avatar_url: null,
      email: 'ada@example.com',
      created_at: T,
      updated_at: T,
      change_seq: 3,
      deleted_at: null,
    };
    const profile: ProfileRecord = toCamelKeys(profileRow);

    await db.documents.put(document);
    await db.accessGrants.put(grant);
    await db.documentUserState.put(state);
    await db.profiles.put(profile);

    expect(await db.documents.get(docId)).toEqual(document);
    expect(await db.accessGrants.get(['document', docId, 'user', userId])).toEqual(grant);
    expect(await db.documentUserState.get([userId, docId])).toEqual(state);
    expect(await db.profiles.get(userId)).toEqual(profile);
  });

  it('keys grants by resource and principal', async () => {
    const docId = uuidv7();
    const userId = uuidv7();
    const secondId = uuidv7();
    await db.accessGrants.put(synced(grantRow(uuidv7(), docId, userId)));
    await db.accessGrants.put(synced(grantRow(secondId, docId, userId)));

    expect(await db.accessGrants.count()).toBe(1);
    const found = await db.accessGrants
      .where('[resourceType+resourceId]')
      .equals(['document', docId])
      .toArray();
    expect(found.map((g) => g.id)).toEqual([secondId]);
  });

  it('leaves rows with a null indexed field out of that index', async () => {
    await db.documents.put(synced(documentRow(uuidv7())));
    await db.documents.put(synced(documentRow(uuidv7(), T)));

    expect(await db.documents.count()).toBe(2);
    expect(await db.documents.where('deletedAt').above('').count()).toBe(1);
  });

  it('keeps a conflict reason', async () => {
    const id = uuidv7();
    await db.documents.put({
      ...toCamelKeys(documentRow(id)),
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });

    expect(await db.documents.get(id)).toMatchObject({
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });
    const conflicts = await db.documents.where('syncState').equals('conflict').toArray();
    expect(conflicts.map((d) => d.id)).toEqual([id]);
  });

  it('stores typed outbox entries', async () => {
    const id = uuidv7();
    const entry: OutboxEntry = {
      mutationId: uuidv7(),
      op: 'document.update',
      entity: 'document',
      entityId: id,
      payload: { id, patch: { title: 'Renamed' } },
      baseVersion: 1,
      createdAt: T,
      attempts: 0,
    };
    await db.outbox.put(entry);

    const found = await db.outbox
      .where('[entity+entityId+op]')
      .equals(['document', id, 'document.update'])
      .toArray();
    expect(found).toEqual([entry]);

    // @ts-expect-error: a grant op's entity is 'grant', not 'document'
    const mismatched: OutboxEntry = {
      mutationId: uuidv7(),
      op: 'grant.set',
      entity: 'document',
      entityId: id,
      payload: { id, resourceId: id, principalId: id, role: 'editor' },
      baseVersion: null,
      createdAt: T,
      attempts: 0,
    };
    expect(mismatched.op).toBe('grant.set');
  });

  it('keeps databases with different names apart', async () => {
    const other = createLocalDatabase(`test-${uuidv7()}`);
    try {
      const id = uuidv7();
      await db.documents.put(synced(documentRow(id)));
      expect(await other.documents.get(id)).toBeUndefined();
    } finally {
      await other.delete();
    }
  });
});

/** A database as the app's first version made it: `version(1)`'s stores, frozen here. */
function firstVersion(name: string): Dexie {
  const old = new Dexie(name, { addons: [contentAddon] });
  old.version(1).stores({
    documents: 'id, changeSeq, contentEditedAt, deletedAt, purgedAt, syncState',
    accessGrants:
      '[resourceType+resourceId+principalType+principalId], id, [resourceType+resourceId], principalId, syncState',
    documentUserState: '[userId+documentId], userId, lastOpenedAt, syncState',
    profiles: 'id',
    outbox: 'mutationId, createdAt, [entity+entityId+op]',
    syncMeta: 'key',
    ...CONTENT_STORES,
  });
  return old;
}

describe('upgrades', () => {
  it('upgrades version 1: old conflicts are cleared and rejected creates kept', async () => {
    const name = `test-${uuidv7()}`;
    const userId = uuidv7();
    const [renamed, created, plain] = [uuidv7(), uuidv7(), uuidv7()];
    const conflict = (reason: string) => ({ syncState: 'conflict', conflictReason: reason });
    const local = { changeSeq: null };
    const old = firstVersion(name);
    await old.table('documents').bulkAdd([
      { ...toCamelKeys(documentRow(renamed)), ...local, version: 3, ...conflict('forbidden') },
      { ...toCamelKeys(documentRow(created)), ...local, version: 0, ...conflict('invalid') },
      { ...toCamelKeys(documentRow(plain)), syncState: 'pending' },
    ]);
    await old.table('accessGrants').bulkAdd([
      { ...toCamelKeys(grantRow(uuidv7(), renamed, userId)), ...conflict('forbidden') },
      { ...toCamelKeys(grantRow(uuidv7(), created, userId)), ...conflict('invalid') },
    ]);
    await old.table('documentUserState').bulkAdd([
      { userId, documentId: renamed, starred: true, ...conflict('trashed') },
      { userId, documentId: created, starred: true, ...conflict('not_found') },
    ]);
    await old.table('syncMeta').bulkAdd([
      { key: 'userId', value: userId },
      { key: 'restoreConflicts', value: [{ documentId: uuidv7(), reason: 'owner_rule' }] },
    ]);
    await old.table('contents').bulkAdd([{ key: renamed }, { key: created }]);
    old.close();

    const upgraded = createLocalDatabase(name);
    try {
      const row = await upgraded.documents.get(renamed);
      expect(row).toMatchObject({ syncState: 'synced', version: 3 });
      expect(row).not.toHaveProperty('conflictReason');
      expect(await upgraded.documents.get(created)).toMatchObject(conflict('invalid'));
      expect(await upgraded.documents.get(plain)).toMatchObject({ syncState: 'pending' });
      const grant = (id: string) => upgraded.accessGrants.get(['document', id, 'user', userId]);
      expect(await grant(created)).toMatchObject({ syncState: 'pending' });
      expect(await grant(created)).not.toHaveProperty('conflictReason');
      expect(await grant(renamed)).toMatchObject({ syncState: 'synced' });
      expect(await grant(renamed)).not.toHaveProperty('conflictReason');
      const state = await upgraded.documentUserState.get([userId, renamed]);
      expect(state).toMatchObject({ starred: true, syncState: 'synced' });
      expect(state).not.toHaveProperty('conflictReason');
      expect(await upgraded.documentUserState.get([userId, created])).toMatchObject({
        starred: true,
        syncState: 'pending',
      });
      expect(await upgraded.syncMeta.toCollection().primaryKeys()).toEqual(['userId']);
      expect(await upgraded.contents.count()).toBe(2);
      expect(await upgraded.rejectedChanges.count()).toBe(0);
    } finally {
      await upgraded.delete();
    }
  });

  it('a version 2 database keeps its content, all of it waiting', async () => {
    const name = `test-${uuidv7()}`;
    const id = uuidv7();
    const written = await newYDoc();
    written.getText('t').insert(0, 'kept');
    const old = firstVersion(name);
    old.version(2).stores({ rejectedChanges: 'mutationId, documentId' });
    // `y-dexie` stores a doc given on `add` as one update row, as `saveContent` relies on.
    await old.table('contents').add({ key: id, doc: written });
    const before = await old.table('$contents.doc_updates').where('k').equals(id).toArray();
    expect(before).toHaveLength(1);
    old.close();

    const upgraded = createLocalDatabase(name);
    try {
      const after = await upgraded.table('$contents.doc_updates').where('k').equals(id).toArray();
      expect(after).toEqual(before);
      const doc = await newYDoc();
      const handle = attachPersistence(upgraded, doc, id);
      await handle.whenSynced;
      expect(doc.getText('t').toJSON()).toBe('kept');
      await handle.detach();
      expect(await waitingContent(upgraded)).toEqual([
        { documentId: id, kind: 'content', last: expect.any(Number) as number },
      ]);
    } finally {
      await upgraded.delete();
    }
  });

  it('a version 3 database keeps its content, upload records and rejected changes', async () => {
    const name = `test-${uuidv7()}`;
    const id = uuidv7();
    const written = await newYDoc();
    written.getText('t').insert(0, 'kept');
    const old = firstVersion(name);
    old.version(2).stores({ rejectedChanges: 'mutationId, documentId' });
    old.version(3).stores({ ...CONTENT_UPLOAD_STORES });
    await old.table('contents').add({ key: id, doc: written });
    const before = await old.table('$contents.doc_updates').where('k').equals(id).toArray();
    expect(before).toHaveLength(1);
    const upload = { key: id, through: (before[0] as { i: number }).i };
    await old.table('contentUploads').add(upload);
    const rejected = {
      mutationId: uuidv7(),
      documentId: id,
      op: 'document.update',
      payload: { id, patch: { title: 'Mine' } },
      reason: 'forbidden',
      changedAt: T,
    };
    await old.table('rejectedChanges').add(rejected);
    old.close();

    const upgraded = createLocalDatabase(name);
    try {
      expect(await upgraded.refusedEdits.count()).toBe(0);
      const after = await upgraded.table('$contents.doc_updates').where('k').equals(id).toArray();
      expect(after).toEqual(before);
      expect(await upgraded.contentUploads.toArray()).toEqual([upload]);
      expect(await upgraded.rejectedChanges.toArray()).toEqual([rejected]);
      const doc = await newYDoc();
      const handle = attachPersistence(upgraded, doc, id);
      await handle.whenSynced;
      expect(doc.getText('t').toJSON()).toBe('kept');
      await handle.detach();
      expect(await waitingContent(upgraded)).toEqual([]);
    } finally {
      await upgraded.delete();
    }
  });

  it('a version 4 database keeps its content, upload records and refused edits', async () => {
    const name = `test-${uuidv7()}`;
    const id = uuidv7();
    const written = await newYDoc();
    written.getText('t').insert(0, 'kept');
    const old = firstVersion(name);
    old.version(2).stores({ rejectedChanges: 'mutationId, documentId' });
    old.version(3).stores({ ...CONTENT_UPLOAD_STORES });
    old.version(4).stores({ refusedEdits: 'id, documentId' });
    await old.table('contents').add({ key: id, doc: written });
    const before = await old.table('$contents.doc_updates').where('k').equals(id).toArray();
    expect(before).toHaveLength(1);
    const upload = { key: id, through: (before[0] as { i: number }).i };
    await old.table('contentUploads').add(upload);
    const refused = { id: uuidv7(), documentId: id, kind: 'content', copy: new Uint8Array([1, 2]) };
    await old.table('refusedEdits').add(refused);
    old.close();

    const upgraded = createLocalDatabase(name);
    try {
      expect(await upgraded.contentBases.count()).toBe(0);
      const after = await upgraded.table('$contents.doc_updates').where('k').equals(id).toArray();
      expect(after).toEqual(before);
      expect(await upgraded.contentUploads.toArray()).toEqual([upload]);
      expect(await upgraded.refusedEdits.toArray()).toEqual([refused]);
      expect(await waitingContent(upgraded)).toEqual([]);
    } finally {
      await upgraded.delete();
    }
  });
});
