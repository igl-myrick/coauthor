import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  attachPersistence,
  contentKey,
  contentStamp,
  waitingContent,
} from '@coauthor/editor/persistence';
import { uuidv7, type DocumentKind, type Uuid } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import type { AccessGrantRecord } from './records';
import { discardSetAside, loweredRole, resetToServer, saveSetAside } from './refused-edits';
import {
  outboxEntries,
  seedDocument,
  seedGrant,
  seedRefusedEdits,
  signIn,
  writeContent,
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

type Role = AccessGrantRecord['role'];

/** A synced document on which the user has `role`. Returns its ID. */
const seedWithRole = async (role: Role): Promise<Uuid> => {
  const { id } = await seedDocument(db);
  await seedGrant(db, { resourceId: id, principalId: userId, role });
  return id;
};

const docWith = (text: string): Y.Doc => {
  const doc = new Y.Doc();
  doc.getText('t').insert(0, text);
  return doc;
};

/** The text stored under `key`, as a doc opened now would show it. */
const storedText = async (key: string): Promise<string> => {
  const doc = new Y.Doc();
  const handle = attachPersistence(db, doc, key);
  await handle.whenSynced;
  await handle.detach();
  return doc.getText('t').toJSON();
};

describe('loweredRole', () => {
  it.each<[Role, DocumentKind, string | null]>([
    ['viewer', 'content', 'viewer'],
    ['viewer', 'comments', 'viewer'],
    ['commenter', 'content', 'commenter'],
    ['commenter', 'comments', null],
    ['editor', 'content', null],
    ['editor', 'comments', null],
    ['owner', 'content', null],
    ['owner', 'comments', null],
  ])('for a %s and %s', async (role, kind, expected) => {
    const id = await seedWithRole(role);

    expect(await loweredRole(db, userId, id, kind)).toBe(expected);
  });

  it('is null once access is revoked', async () => {
    const { id } = await seedDocument(db);
    await seedGrant(db, {
      resourceId: id,
      principalId: userId,
      role: 'viewer',
      revokedAt: '2026-12-02T09:00:00.000Z',
    });

    expect(await loweredRole(db, userId, id, 'content')).toBeNull();
  });

  it.each(['deletedAt', 'purgedAt'] as const)('is null with %s set', async (field) => {
    const id = await seedWithRole('viewer');
    await db.documents.update(id, { [field]: '2026-12-02T09:00:00.000Z' });

    expect(await loweredRole(db, userId, id, 'content')).toBeNull();
  });

  it('is null without a document row, or without a grant of the user', async () => {
    const missing = uuidv7();
    await seedGrant(db, { resourceId: missing, principalId: userId, role: 'viewer' });
    const { id: notShared } = await seedDocument(db);
    await seedGrant(db, { resourceId: notShared, principalId: uuidv7(), role: 'viewer' });

    expect(await loweredRole(db, userId, missing, 'content')).toBeNull();
    expect(await loweredRole(db, userId, notShared, 'content')).toBeNull();
  });
});

describe('resetToServer', () => {
  const copy = new Uint8Array([1, 2, 3]);

  /** A viewer's document with a refused edit, and the reset for it. */
  const seedRefused = async (kind: DocumentKind = 'content') => {
    const id = await seedWithRole('viewer');
    const key = contentKey(id, kind);
    await writeContent(db, key);
    const reset = {
      userId,
      documentId: id,
      kind,
      server: docWith('server'),
      since: await contentStamp(db, key),
      refused: { copy, comments: 0 as const },
    };
    return { id, key, reset };
  };

  it("swaps in the server's version and records what was refused", async () => {
    const { id, key, reset } = await seedRefused();

    expect(await resetToServer(db, reset)).toBe(true);

    expect(await db.refusedEdits.toArray()).toEqual([
      {
        id: expect.any(String) as string,
        documentId: id,
        kind: 'content',
        role: 'viewer',
        refusedAt: expect.any(String) as string,
        copy,
        comments: 0,
      },
    ]);
    expect(await waitingContent(db)).toEqual([]);
    expect(await storedText(key)).toBe('server');
  });

  it('resets comments alone, and records how many were lost', async () => {
    const { id, key, reset } = await seedRefused('comments');
    await writeContent(db, id);

    expect(await resetToServer(db, { ...reset, refused: { copy: null, comments: 2 } })).toBe(true);

    expect(await db.refusedEdits.toArray()).toMatchObject([
      { documentId: id, kind: 'comments', copy: null, comments: 2 },
    ]);
    expect(await storedText(key)).toBe('server');
    expect(await storedText(id)).toBe('secret');
  });

  it('writes no record when nothing visible was lost', async () => {
    const { key, reset } = await seedRefused();

    expect(await resetToServer(db, { ...reset, refused: null })).toBe(true);

    expect(await db.refusedEdits.count()).toBe(0);
    expect(await storedText(key)).toBe('server');
  });

  it('keeps no copy when copying is off', async () => {
    const { id, reset } = await seedRefused();
    await db.documents.update(id, { allowCopies: false });

    expect(await resetToServer(db, reset)).toBe(true);

    expect(await db.refusedEdits.toArray()).toMatchObject([{ documentId: id, copy: null }]);
  });

  type Refused = Awaited<ReturnType<typeof seedRefused>>;
  it.each<[string, (seeded: Refused) => Promise<unknown>]>([
    [
      'the role was raised',
      ({ id }) => db.accessGrants.update(['document', id, 'user', userId], { role: 'editor' }),
    ],
    ['another user signed in', () => signIn(db)],
    ['nobody is signed in', () => db.syncMeta.delete('userId')],
    [
      'the document is in Trash',
      ({ id }) => db.documents.update(id, { deletedAt: '2026-12-02T09:00:00.000Z' }),
    ],
    ['an edit was saved since', ({ key }) => writeContent(db, key)],
    [
      'the content was replaced since',
      async ({ reset }) => {
        // A replacement counts as received, so `lastOwn` is 0 after it, as it is made here.
        await resetToServer(db, { ...reset, refused: null });
        reset.since = { ...reset.since, lastOwn: 0 };
      },
    ],
  ])('changes nothing if %s', async (_, happen) => {
    const seeded = await seedRefused();
    await happen(seeded);
    const { key, reset } = seeded;
    const before = await contentStamp(db, key);
    const text = await storedText(key);

    expect(await resetToServer(db, { ...reset, server: docWith('too late') })).toBe(false);

    expect(await contentStamp(db, key)).toEqual(before);
    expect(await storedText(key)).toBe(text);
    expect(await db.refusedEdits.count()).toBe(0);
  });

  it('keeps the old content if the record cannot be written', async () => {
    const { key, reset } = await seedRefused();
    db.refusedEdits.hook('creating', () => {
      throw new Error('full');
    });

    await expect(resetToServer(db, reset)).rejects.toThrow('full');

    expect(await contentStamp(db, key)).toEqual(reset.since);
    expect(await storedText(key)).toBe('secret');
  });
});

describe('saveSetAside', () => {
  it('creates the document and deletes the record, once', async () => {
    const { id: documentId } = await seedDocument(db);
    const id = await seedRefusedEdits(db, documentId);
    const input = { title: 'Copy of Notes', content: docWith('mine') };

    const created = await saveSetAside(db, id, input);

    if (created === null) throw new Error('Nothing was created');
    expect(await db.documents.get(created)).toMatchObject({
      title: 'Copy of Notes',
      syncState: 'pending',
    });
    expect(await storedText(created)).toBe('mine');
    expect(await outboxEntries(db)).toMatchObject([{ op: 'document.create', entityId: created }]);
    expect(await db.refusedEdits.count()).toBe(0);

    expect(await saveSetAside(db, id, input)).toBeNull();
    expect(await db.documents.count()).toBe(2);
  });

  it('keeps the record when creating fails', async () => {
    const { id: documentId } = await seedDocument(db);
    const id = await seedRefusedEdits(db, documentId);
    db.outbox.hook('creating', () => {
      throw new Error('full');
    });

    await expect(
      saveSetAside(db, id, { title: 'Copy of Notes', content: docWith('mine') }),
    ).rejects.toThrow('full');

    expect(await db.refusedEdits.get(id)).toBeDefined();
    expect(await db.documents.count()).toBe(1);
    expect(await db.contents.count()).toBe(0);
  });
});

describe('discardSetAside', () => {
  it('forgets only these records, and ignores IDs already gone', async () => {
    const { id: documentId } = await seedDocument(db);
    const first = await seedRefusedEdits(db, documentId);
    const kept = await seedRefusedEdits(db, documentId);

    await discardSetAside(db, [first, uuidv7()]);

    expect(await db.refusedEdits.toCollection().primaryKeys()).toEqual([kept]);
  });
});
