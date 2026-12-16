import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7, type PullPage, type PullResponse, type Uuid } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { renameDocument } from './documents';
import { UserChangedError } from './errors';
import { applyPage, pullAll } from './pull';
import {
  fakeTransport,
  page,
  seedDocument,
  seedGrant,
  seedUserState,
  serverDocument,
  serverGrant,
  serverProfile,
  serverUserState,
  signIn,
} from './testing';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
});

afterEach(async () => {
  await db.delete();
});

const apply = (p: PullPage, advanceCursor = true) => applyPage(db, userId, p, { advanceCursor });

async function storedCursor(): Promise<number | undefined> {
  const meta = await db.syncMeta.get('cursor');
  return meta?.key === 'cursor' ? meta.value : undefined;
}

const setCursor = (value: number) => db.syncMeta.put({ key: 'cursor', value });

/** A transport answering each pull with the next response in order. */
const pages = (...responses: PullResponse[]) => {
  let calls = 0;
  return fakeTransport({
    pull: () => {
      const response = responses[calls++];
      if (response === undefined) return Promise.reject(new Error('no more pages'));
      return Promise.resolve(response);
    },
  });
};

/** A synced document with the user's grant, state row and both content docs. */
async function localDocument(overrides: Parameters<typeof seedDocument>[1] = {}) {
  const doc = await seedDocument(db, overrides);
  await seedGrant(db, { resourceId: doc.id, principalId: userId });
  await seedUserState(db, { userId, documentId: doc.id });
  await db.contents.bulkAdd([{ key: doc.id }, { key: `${doc.id}:comments` }]);
  return doc;
}

async function expectRemoved(id: Uuid) {
  expect(await db.documents.get(id)).toBeUndefined();
  expect(
    await db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).count(),
  ).toBe(0);
  expect(await db.documentUserState.get([userId, id])).toBeUndefined();
  expect(await db.contents.get(id)).toBeUndefined();
  expect(await db.contents.get(`${id}:comments`)).toBeUndefined();
}

describe('rows', () => {
  it('puts documents, grants, state and profiles as synced', async () => {
    const doc = serverDocument({ allow_copies: false, change_seq: 20 });
    const grant = serverGrant({ resource_id: doc.id, principal_id: userId, role: 'owner' });
    const state = serverUserState({ user_id: userId, document_id: doc.id, starred: true });
    const profile = serverProfile({ id: userId, display_name: 'Me' });

    await apply(
      page({ documents: [doc], grants: [grant], user_state: [state], profiles: [profile] }),
    );

    expect(await db.documents.get(doc.id)).toEqual({
      id: doc.id,
      title: 'Notes',
      allowCopies: false,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
      contentEditedAt: null,
      deletedAt: null,
      deletedBy: null,
      purgedAt: null,
      version: 3,
      changeSeq: 20,
      syncState: 'synced',
    });
    expect(await db.accessGrants.get(['document', doc.id, 'user', userId])).toMatchObject({
      id: grant.id,
      role: 'owner',
      changeSeq: 21,
      syncState: 'synced',
    });
    expect(await db.documentUserState.get([userId, doc.id])).toMatchObject({
      starred: true,
      changeSeq: 22,
      syncState: 'synced',
    });
    expect(await db.profiles.get(userId)).toEqual({
      id: userId,
      displayName: 'Me',
      avatarUrl: null,
      email: 'sam@example.com',
      createdAt: profile.created_at,
      updatedAt: profile.updated_at,
      changeSeq: 23,
      deletedAt: null,
    });
  });

  it('a pulled grant replaces the local one and its id', async () => {
    const doc = await seedDocument(db);
    const local = await seedGrant(db, { resourceId: doc.id, principalId: userId });
    const pulled = serverGrant({ resource_id: doc.id, principal_id: userId, role: 'viewer' });
    expect(pulled.id).not.toBe(local.id);

    await apply(page({ grants: [pulled] }));

    const grants = await db.accessGrants.toArray();
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ id: pulled.id, role: 'viewer', syncState: 'synced' });
  });

  it('keeps conflict when writing server values', async () => {
    const doc = await seedDocument(db, { syncState: 'conflict', conflictReason: 'forbidden' });

    await apply(page({ documents: [serverDocument({ id: doc.id, title: 'Server' })] }));

    expect(await db.documents.get(doc.id)).toMatchObject({
      title: 'Server',
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });
  });

  it('a page for another user writes nothing', async () => {
    await signIn(db);
    const doc = serverDocument();

    await expect(apply(page({ documents: [doc] }))).rejects.toBeInstanceOf(UserChangedError);

    expect(await db.documents.get(doc.id)).toBeUndefined();
    expect(await storedCursor()).toBeUndefined();
  });
});

describe('protected rows', () => {
  it('skips a protected row and holds the cursor', async () => {
    const doc = await seedDocument(db);
    await renameDocument(db, doc.id, 'Mine');
    await setCursor(50);
    const other = serverDocument();

    const result = await apply(
      page({ documents: [serverDocument({ id: doc.id, title: 'Server' }), other], cursor: 100 }),
    );

    expect(result.skipped).toBe(true);
    expect(await db.documents.get(doc.id)).toMatchObject({ title: 'Mine', syncState: 'pending' });
    expect(await db.documents.get(other.id)).toMatchObject({ syncState: 'synced' });
    expect(await storedCursor()).toBe(50);
  });

  it('pullAll stops at a held page', async () => {
    const doc = await seedDocument(db);
    await renameDocument(db, doc.id, 'Mine');
    const transport = pages(
      page({ documents: [serverDocument({ id: doc.id })], cursor: 10, has_more: true }),
      page({ cursor: 20 }),
    );

    expect(await pullAll(db, transport, userId, 500)).toBe('held');

    expect(transport.pulled).toEqual([0]);
    expect(await storedCursor()).toBeUndefined();
  });
});

describe('removed IDs', () => {
  it('removed clears metadata and both content docs', async () => {
    const doc = await localDocument();

    const result = await apply(page({ removed: [doc.id] }));

    await expectRemoved(doc.id);
    expect(result).toEqual({ skipped: false, documentIds: [], removed: [doc.id] });
    expect(await storedCursor()).toBe(100);
  });

  it('removed skips a protected document and holds the cursor', async () => {
    const doc = await localDocument();
    await renameDocument(db, doc.id, 'Mine');
    await setCursor(50);

    const result = await apply(page({ removed: [doc.id], cursor: 100 }));

    expect(result.skipped).toBe(true);
    expect(await db.documents.get(doc.id)).toMatchObject({ title: 'Mine' });
    expect(await db.contents.get(doc.id)).toBeDefined();
    expect(await storedCursor()).toBe(50);
  });

  it('removed keeps a rejected create', async () => {
    const doc = await localDocument({
      changeSeq: null,
      version: 0,
      syncState: 'conflict',
      conflictReason: 'invalid',
    });

    const result = await apply(page({ removed: [doc.id] }));

    expect(result.skipped).toBe(false);
    expect(await db.documents.get(doc.id)).toMatchObject({
      syncState: 'conflict',
      conflictReason: 'invalid',
    });
    expect(await db.contents.get(doc.id)).toBeDefined();
    expect(await db.contents.get(`${doc.id}:comments`)).toBeDefined();
  });

  it('removed wins over a row in the same page', async () => {
    const doc = serverDocument();
    const grant = serverGrant({ resource_id: doc.id, principal_id: userId });
    const state = serverUserState({ user_id: userId, document_id: doc.id });

    const result = await apply(
      page({ documents: [doc], grants: [grant], user_state: [state], removed: [doc.id] }),
    );

    await expectRemoved(doc.id);
    expect(result.documentIds).toEqual([]);
    expect(result.removed).toEqual([doc.id]);
  });
});

describe('profile cleanup', () => {
  it('cleanup keeps own profile and profiles named by grants, revoked grants and grantedBy', async () => {
    const doc = await seedDocument(db);
    const [live, revoked, sharer, unnamed] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    await seedGrant(db, { resourceId: doc.id, principalId: live, grantedBy: sharer });
    await seedGrant(db, {
      resourceId: doc.id,
      principalId: revoked,
      revokedAt: '2026-12-02T09:00:00.000Z',
    });
    const ids = [userId, live, revoked, sharer, unnamed];

    await apply(page({ profiles: ids.map((id) => serverProfile({ id })) }));

    const kept = (await db.profiles.toArray()).map((p) => p.id).sort();
    expect(kept).toEqual([userId, live, revoked, sharer].sort());
  });
});

describe('cursor', () => {
  it('the cursor commits with its page', async () => {
    const doc = await seedDocument(db, { title: 'Old' });
    await setCursor(50);
    db.profiles.hook('creating', () => {
      throw new Error('forced');
    });
    const other = serverDocument();

    await expect(
      apply(
        page({
          documents: [serverDocument({ id: doc.id, title: 'New' }), other],
          grants: [serverGrant({ resource_id: other.id, principal_id: userId })],
          profiles: [serverProfile()],
          cursor: 100,
        }),
      ),
    ).rejects.toThrow('forced');

    expect(await db.documents.get(doc.id)).toMatchObject({ title: 'Old' });
    expect(await db.documents.get(other.id)).toBeUndefined();
    expect(await db.accessGrants.count()).toBe(0);
    expect(await storedCursor()).toBe(50);
  });

  it('advanceCursor false applies the rows and keeps the cursor', async () => {
    await setCursor(50);
    const doc = serverDocument();

    const result = await apply(page({ documents: [doc], cursor: 100 }), false);

    expect(result).toEqual({ skipped: false, documentIds: [doc.id], removed: [] });
    expect(await db.documents.get(doc.id)).toBeDefined();
    expect(await storedCursor()).toBe(50);
  });

  it('restoreConflicts marks the returned document and empties the list', async () => {
    const doc = serverDocument();
    const later = uuidv7();
    await db.syncMeta.put({
      key: 'restoreConflicts',
      value: [
        { documentId: doc.id, reason: 'owner_rule' },
        { documentId: later, reason: 'forbidden' },
      ],
    });

    await apply(page({ documents: [doc] }));

    expect(await db.documents.get(doc.id)).toMatchObject({
      syncState: 'conflict',
      conflictReason: 'owner_rule',
    });
    expect(await db.syncMeta.get('restoreConflicts')).toEqual({
      key: 'restoreConflicts',
      value: [{ documentId: later, reason: 'forbidden' }],
    });

    await apply(page({ documents: [serverDocument({ id: later })] }));

    expect(await db.syncMeta.get('restoreConflicts')).toEqual({
      key: 'restoreConflicts',
      value: [],
    });
  });

  it('a removed document drops its restoreConflicts entry', async () => {
    const doc = await localDocument();
    await db.syncMeta.put({
      key: 'restoreConflicts',
      value: [{ documentId: doc.id, reason: 'owner_rule' }],
    });

    await apply(page({ removed: [doc.id] }));

    await expectRemoved(doc.id);
    expect(await db.syncMeta.get('restoreConflicts')).toEqual({
      key: 'restoreConflicts',
      value: [],
    });
  });

  it('a completed pull from cursor 0 drops restoreConflicts it did not settle', async () => {
    const lost = uuidv7();
    const returned = serverDocument();
    await db.syncMeta.put({
      key: 'restoreConflicts',
      value: [
        { documentId: lost, reason: 'owner_rule' },
        { documentId: returned.id, reason: 'forbidden' },
      ],
    });
    const restores = async () => {
      const meta = await db.syncMeta.get('restoreConflicts');
      return meta?.key === 'restoreConflicts' ? meta.value : undefined;
    };

    // A pull from a later cursor keeps the entry: only a full pull can settle it.
    await setCursor(50);
    await pullAll(db, pages(page({ cursor: 60 })), userId, 500);
    expect(await restores()).toHaveLength(2);

    await setCursor(0);
    const responses = [
      page({ documents: [returned], cursor: 10, has_more: true }),
      page({ cursor: 20 }),
    ];
    let afterFirstPage: unknown;
    const transport = fakeTransport({
      pull: async (cursor) => {
        if (cursor === 10) afterFirstPage = await restores();
        return responses.shift()!;
      },
    });

    expect(await pullAll(db, transport, userId, 500)).toBe('done');

    // Kept while pages remain; dropped once the last page is applied.
    expect(afterFirstPage).toEqual([{ documentId: lost, reason: 'owner_rule' }]);
    expect(await restores()).toEqual([]);
    expect(await db.documents.get(returned.id)).toMatchObject({
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });
  });

  it('a held pull from cursor 0 keeps restoreConflicts', async () => {
    const doc = await localDocument();
    await renameDocument(db, doc.id, 'Mine');
    const lost = uuidv7();
    await db.syncMeta.put({
      key: 'restoreConflicts',
      value: [{ documentId: lost, reason: 'owner_rule' }],
    });
    await setCursor(0);

    const transport = pages(page({ documents: [serverDocument({ id: doc.id })], cursor: 10 }));
    expect(await pullAll(db, transport, userId, 500)).toBe('held');

    expect(await db.syncMeta.get('restoreConflicts')).toEqual({
      key: 'restoreConflicts',
      value: [{ documentId: lost, reason: 'owner_rule' }],
    });
  });

  it('pages until has_more is false', async () => {
    const transport = pages(
      page({ documents: [serverDocument()], cursor: 10, has_more: true }),
      page({ documents: [serverDocument()], cursor: 20, has_more: true }),
      page({ documents: [serverDocument()], cursor: 30 }),
    );

    expect(await pullAll(db, transport, userId, 500)).toBe('done');

    expect(transport.pulled).toEqual([0, 10, 20]);
    expect(await db.documents.count()).toBe(3);
    expect(await storedCursor()).toBe(30);
  });

  it('reset_required returns reset without writing', async () => {
    await setCursor(50);
    const transport = pages({ reset_required: true });

    expect(await pullAll(db, transport, userId, 500)).toBe('reset');

    expect(transport.pulled).toEqual([50]);
    expect(await storedCursor()).toBe(50);
  });
});

// Some browsers run one write transaction at a time, whatever its tables: while a page is
// applied, edits to an open document wait to be saved, and a reload then loses them.
describe('how long applying a page holds the database', () => {
  /** The database calls made by applying a page of `count` documents, each shared by someone. */
  async function callsFor(count: number): Promise<string[]> {
    const calls: string[] = [];
    const rows = Array.from({ length: count }, () => {
      const sharer = uuidv7();
      const doc = serverDocument();
      return {
        doc,
        grant: serverGrant({ resource_id: doc.id, principal_id: userId, granted_by: sharer }),
        state: serverUserState({ user_id: userId, document_id: doc.id }),
        profile: serverProfile({ id: sharer }),
      };
    });
    db.close();
    db.use({
      stack: 'dbcore',
      name: 'calls',
      create: (core) => ({
        ...core,
        table(name) {
          const table = core.table(name);
          const note = <A, R>(method: string, call: (arg: A) => R) => {
            return (arg: A): R => {
              calls.push(`${name}.${method}`);
              return call(arg);
            };
          };
          return {
            ...table,
            get: note('get', (req: Parameters<typeof table.get>[0]) => table.get(req)),
            getMany: note('getMany', (req: Parameters<typeof table.getMany>[0]) =>
              table.getMany(req),
            ),
            query: note('query', (req: Parameters<typeof table.query>[0]) => table.query(req)),
            openCursor: note('openCursor', (req: Parameters<typeof table.openCursor>[0]) =>
              table.openCursor(req),
            ),
            count: note('count', (req: Parameters<typeof table.count>[0]) => table.count(req)),
            mutate: note('mutate', (req: Parameters<typeof table.mutate>[0]) => table.mutate(req)),
          };
        },
      }),
    });
    await db.open();
    calls.length = 0;
    await apply(
      page({
        documents: rows.map((row) => row.doc),
        grants: rows.map((row) => row.grant),
        user_state: rows.map((row) => row.state),
        profiles: rows.map((row) => row.profile),
      }),
    );
    return [...calls];
  }

  it("doesn't grow with the page's rows", async () => {
    const one = await callsFor(1);
    const many = await callsFor(50);
    expect(await db.documents.count()).toBe(51);
    expect(await db.profiles.count()).toBeGreaterThanOrEqual(51);
    expect(many).toEqual(one);
    // A cursor is a round trip per row.
    expect(many).not.toContain('accessGrants.openCursor');
  });
});
