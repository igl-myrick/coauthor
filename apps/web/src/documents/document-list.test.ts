import 'fake-indexeddb/auto';
import { countRequests } from '@coauthor/editor/testing';
import {
  bindUser,
  createDocument,
  setArchived,
  trashDocument,
  type AccessGrantRecord,
  type DocumentRecord,
  type DocumentUserStateRecord,
  type LocalDatabase,
  type ProfileRecord,
} from '@coauthor/sync';
import { uuidv7, type Timestamp, type Uuid } from '@coauthor/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { putRefusedEdits, putRejectedRename } from '../test/seed';
import { readDocumentList } from './document-list';
import type { ListName } from './document-lists';

let db: LocalDatabase;
let me: Uuid;

beforeEach(async () => {
  db = testDatabase();
  me = uuidv7();
  await bindUser(db, me);
});

afterEach(async () => {
  await db.delete();
});

const HOUR = 3_600_000;
const ago = (ms: number): Timestamp => new Date(Date.now() - ms).toISOString();

/** A document row as a pull writes it. */
async function pulledDocument(overrides: Partial<DocumentRecord> = {}): Promise<Uuid> {
  const id = overrides.id ?? uuidv7();
  await db.documents.put({
    id,
    title: 'Pulled',
    allowCopies: true,
    createdAt: ago(48 * HOUR),
    updatedAt: ago(48 * HOUR),
    contentEditedAt: null,
    deletedAt: null,
    deletedBy: null,
    purgedAt: null,
    version: 1,
    changeSeq: 1,
    syncState: 'synced',
    ...overrides,
  });
  return id;
}

async function ownerGrant(
  documentId: Uuid,
  principalId: Uuid,
  overrides: Partial<AccessGrantRecord> = {},
): Promise<void> {
  await db.accessGrants.put({
    id: uuidv7(),
    resourceType: 'document',
    resourceId: documentId,
    principalType: 'user',
    principalId,
    role: 'owner',
    sourceLinkId: null,
    grantedBy: principalId,
    createdAt: ago(48 * HOUR),
    updatedAt: ago(48 * HOUR),
    revokedAt: null,
    version: 1,
    changeSeq: 1,
    syncState: 'synced',
    ...overrides,
  });
}

async function profile(id: Uuid, overrides: Partial<ProfileRecord> = {}): Promise<void> {
  await db.profiles.put({
    id,
    displayName: 'Grace Hopper',
    email: 'grace@example.com',
    avatarUrl: null,
    createdAt: ago(HOUR),
    updatedAt: ago(HOUR),
    changeSeq: 1,
    deletedAt: null,
    ...overrides,
  });
}

const read = async (list: ListName = 'all') => (await readDocumentList(db, me, list)).items;
const titlesIn = async (list: ListName) => (await read(list)).map((item) => item.title);
const titles = () => titlesIn('all');

const LISTS: ListName[] = ['all', 'recent', 'starred', 'shared', 'archived', 'trash'];
/** The lists that hold a document with this title. */
const listsWith = async (title: string) => {
  const found: ListName[] = [];
  for (const list of LISTS) if ((await titlesIn(list)).includes(title)) found.push(list);
  return found;
};

/** A personal state row as a pull writes it. */
async function state(
  documentId: Uuid,
  overrides: Partial<DocumentUserStateRecord> = {},
): Promise<void> {
  await db.documentUserState.put({
    userId: me,
    documentId,
    starred: false,
    starredChangedAt: null,
    archived: false,
    archivedChangedAt: null,
    lastOpenedAt: null,
    changeSeq: 1,
    syncState: 'synced',
    ...overrides,
  });
}

test('lists live documents, newest first', async () => {
  await createDocument(db, { title: 'First' });
  await createDocument(db, { title: 'Second' });
  await createDocument(db, { title: 'Third' });

  expect(await titles()).toEqual(['Third', 'Second', 'First']);
});

test('leaves out trashed, purged and archived documents', async () => {
  const a = await createDocument(db, { title: 'A' });
  await pulledDocument({ title: 'B', purgedAt: ago(HOUR) });
  const c = await createDocument(db, { title: 'C' });
  await createDocument(db, { title: 'D' });

  await trashDocument(db, a);
  await setArchived(db, c, true);

  expect(await titles()).toEqual(['D']);
});

test('sorts by last edited, falling back to created', async () => {
  await pulledDocument({ title: 'Edited', createdAt: ago(24 * HOUR), contentEditedAt: ago(HOUR) });
  await pulledDocument({ title: 'Never edited', createdAt: ago(2 * HOUR) });

  expect(await titles()).toEqual(['Edited', 'Never edited']);
});

test('sorts by time, not by string', async () => {
  // As strings, '…10:00:00Z' sorts after '…10:00:00.5+00:00' ('Z' > '.'); as times, it is earlier.
  await pulledDocument({ title: 'Client', contentEditedAt: '2026-12-08T10:00:00Z' });
  await pulledDocument({ title: 'Server', contentEditedAt: '2026-12-08T10:00:00.5+00:00' });

  expect(await titles()).toEqual(['Server', 'Client']);
});

test('owner is You for the signed-in user', async () => {
  await createDocument(db, { title: 'Mine' });

  const [item] = await read();
  expect(item?.ownerName).toBe('You');
});

test('owner is Unknown user without a live profile or owner grant', async () => {
  const grace = uuidv7();
  const gone = uuidv7();
  const a = await pulledDocument({ title: 'Grace', createdAt: ago(3 * HOUR) });
  const b = await pulledDocument({ title: 'Gone', createdAt: ago(4 * HOUR) });
  await pulledDocument({ title: 'No grant', createdAt: ago(5 * HOUR) });
  await ownerGrant(a, grace);
  await ownerGrant(b, gone);
  await profile(grace);
  await profile(gone, { displayName: 'Former', email: null, deletedAt: ago(HOUR) });

  const items = await read();
  expect(items.map((item) => [item.title, item.ownerName])).toEqual([
    ['Grace', 'Grace Hopper'],
    ['Gone', 'Unknown user'],
    ['No grant', 'Unknown user'],
  ]);
});

test('a revoked owner grant is not the owner', async () => {
  const before = uuidv7();
  const grace = uuidv7();
  const id = await pulledDocument();
  await ownerGrant(id, before, { revokedAt: ago(HOUR) });
  await ownerGrant(id, grace);
  await profile(before, { displayName: 'Previous owner' });
  await profile(grace);

  const [item] = await read();
  expect(item?.ownerName).toBe('Grace Hopper');
});

test('an item carries its id, title and last edited', async () => {
  const id = await pulledDocument({ title: 'Plan', contentEditedAt: '2026-12-08T10:00:00Z' });

  expect(await read()).toEqual([
    {
      id,
      title: 'Plan',
      ownerName: 'Unknown user',
      lastEdited: '2026-12-08T10:00:00Z',
      isOwner: false,
      collaborators: [],
      starred: false,
      archived: false,
      lastOpened: null,
      trashedAt: null,
      notSaved: null,
    },
  ]);
});

test('collaborators exclude the owner and revoked grants', async () => {
  const id = await pulledDocument();
  const [ben, ana, gone, revoked] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  await ownerGrant(id, me);
  await ownerGrant(id, ben, { role: 'editor' });
  await ownerGrant(id, ana, { role: 'viewer' });
  await ownerGrant(id, gone, { role: 'viewer' });
  await ownerGrant(id, revoked, { role: 'editor', revokedAt: ago(HOUR) });
  await profile(ben, { displayName: 'Ben' });
  await profile(ana, { displayName: 'Ana', avatarUrl: 'https://a.example/a.png' });

  const [item] = await read();
  expect(item?.collaborators).toEqual([
    { id: ana, person: { id: ana, displayName: 'Ana', avatarUrl: 'https://a.example/a.png' } },
    { id: ben, person: { id: ben, displayName: 'Ben', avatarUrl: null } },
    { id: gone, person: null },
  ]);
});

test("isOwner follows the user's own live grant", async () => {
  const mine = await pulledDocument({ title: 'Mine' });
  const theirs = await pulledDocument({ title: 'Theirs' });
  const lost = await pulledDocument({ title: 'Lost' });
  await ownerGrant(mine, me);
  await ownerGrant(theirs, me, { role: 'editor' });
  await ownerGrant(lost, me, { revokedAt: ago(HOUR) });

  const items = await read();
  const owner = (title: string) => items.find((item) => item.title === title)?.isOwner;
  expect(owner('Mine')).toBe(true);
  expect(owner('Theirs')).toBe(false);
  expect(owner('Lost')).toBe(false);
});

test('Recent holds opened documents, last opened first', async () => {
  const b = await pulledDocument({ title: 'B', contentEditedAt: ago(1000) });
  const a = await pulledDocument({ title: 'A' });
  await pulledDocument({ title: 'C' });
  await state(a, { lastOpenedAt: ago(HOUR) });
  await state(b, { lastOpenedAt: ago(2 * HOUR) });

  expect(await titlesIn('recent')).toEqual(['A', 'B']);
});

test('Recent sorts by time, not by string', async () => {
  const client = await pulledDocument({ title: 'Client' });
  const server = await pulledDocument({ title: 'Server' });
  await state(client, { lastOpenedAt: '2026-12-08T10:00:00Z' });
  await state(server, { lastOpenedAt: '2026-12-08T10:00:00.5+00:00' });

  expect(await titlesIn('recent')).toEqual(['Server', 'Client']);
  expect((await read('recent'))[0]?.lastOpened).toBe('2026-12-08T10:00:00.5+00:00');
});

test('Starred holds starred documents, last edited first', async () => {
  const old = await pulledDocument({ title: 'Old', contentEditedAt: ago(2 * HOUR) });
  const recent = await pulledDocument({ title: 'New', contentEditedAt: ago(HOUR) });
  const plain = await pulledDocument({ title: 'Plain' });
  // Opened in the other order, which must not matter here.
  await state(old, { starred: true, lastOpenedAt: ago(1000) });
  await state(recent, { starred: true });
  await state(plain);

  expect(await titlesIn('starred')).toEqual(['New', 'Old']);
});

test("Shared with you holds documents the user doesn't own", async () => {
  const at = (hours: number) => ({ createdAt: ago(hours * HOUR) });
  await ownerGrant(await pulledDocument({ title: 'Mine', ...at(1) }), me);
  await ownerGrant(await pulledDocument({ title: 'Editing', ...at(2) }), me, { role: 'editor' });
  await ownerGrant(await pulledDocument({ title: 'Viewing', ...at(3) }), me, { role: 'viewer' });
  await ownerGrant(await pulledDocument({ title: 'Lost', ...at(4) }), me, {
    role: 'editor',
    revokedAt: ago(HOUR),
  });
  await ownerGrant(await pulledDocument({ title: 'No grant', ...at(5) }), uuidv7());

  expect(await titlesIn('shared')).toEqual(['Editing', 'Viewing']);
});

test('an archived document shows only in Archived, and unarchiving brings the star back', async () => {
  const id = await pulledDocument({ title: 'Put away' });
  await ownerGrant(id, me, { role: 'editor' });
  await state(id, { starred: true, lastOpenedAt: ago(HOUR) });
  expect(await listsWith('Put away')).toEqual(['all', 'recent', 'starred', 'shared']);

  await setArchived(db, id, true);
  expect(await listsWith('Put away')).toEqual(['archived']);
  expect((await read('archived'))[0]).toMatchObject({ archived: true, starred: true });

  await setArchived(db, id, false);
  expect(await listsWith('Put away')).toEqual(['all', 'recent', 'starred', 'shared']);
  expect((await read('starred'))[0]).toMatchObject({ archived: false, starred: true });
});

test.each([false, true])(
  'no list holds a trashed or purged document (archived: %s)',
  async (archived) => {
    for (const gone of [{ deletedAt: ago(HOUR) }, { purgedAt: ago(HOUR) }]) {
      const id = await pulledDocument({ title: 'Gone', ...gone });
      await ownerGrant(id, me, { role: 'editor' });
      await state(id, { starred: true, archived, lastOpenedAt: ago(HOUR) });
    }

    expect(await listsWith('Gone')).toEqual([]);
  },
);

test("Trash holds the user's own trashed documents, newest first", async () => {
  const older = await pulledDocument({ title: 'Older', deletedAt: ago(2 * HOUR), deletedBy: me });
  const newer = await pulledDocument({ title: 'Newer', deletedAt: ago(HOUR), deletedBy: me });
  const live = await pulledDocument({ title: 'Live' });
  const purged = await pulledDocument({
    title: 'Purged',
    deletedAt: ago(HOUR),
    purgedAt: ago(HOUR),
  });
  for (const id of [older, newer, live, purged]) await ownerGrant(id, me);
  await state(older, { archived: true });
  const theirs = await pulledDocument({ title: 'Theirs', deletedAt: ago(HOUR) });
  await ownerGrant(theirs, uuidv7());
  await ownerGrant(theirs, me, { role: 'editor' });

  expect(await titlesIn('trash')).toEqual(['Newer', 'Older']);
  expect((await read('trash')).map((item) => item.trashedAt)).not.toContain(null);
});

test('hasArchived counts live archived documents only', async () => {
  const hasArchived = async () => (await readDocumentList(db, me, 'all')).hasArchived;
  await pulledDocument();
  expect(await hasArchived()).toBe(false);

  await state(await pulledDocument({ deletedAt: ago(HOUR) }), { archived: true });
  expect(await hasArchived()).toBe(false);

  await state(await pulledDocument(), { archived: true });
  expect(await hasArchived()).toBe(true);
});

test("another user's state is ignored", async () => {
  const id = await pulledDocument({ title: 'Plain' });
  await state(id, {
    userId: uuidv7(),
    starred: true,
    archived: true,
    lastOpenedAt: ago(HOUR),
  });

  expect(await listsWith('Plain')).toEqual(['all']);
});

test('notSaved: a rejected create, rejected changes, or nothing', async () => {
  const changed = await pulledDocument({ title: 'Changed' });
  await putRejectedRename(db, changed, 'Mine');
  await putRejectedRename(db, changed, 'Mine again');
  await pulledDocument({ title: 'Saved' });
  const rejected = { syncState: 'conflict', conflictReason: 'invalid', version: 0 } as const;
  await pulledDocument({ title: 'New', ...rejected });
  await putRejectedRename(db, await pulledDocument({ title: 'New, changed', ...rejected }), 'Mine');
  // A conflict an old version of the app left.
  await pulledDocument({ title: 'Old', ...rejected, version: 3 });

  expect(Object.fromEntries((await read()).map((item) => [item.title, item.notSaved]))).toEqual({
    Changed: 'changes',
    Saved: null,
    New: 'create',
    'New, changed': 'create',
    Old: null,
  });
});

test('notSaved: refused edits count as changes', async () => {
  const refused = await pulledDocument({ title: 'Refused' });
  await putRefusedEdits(db, refused);
  await putRefusedEdits(db, refused, { copy: new Uint8Array([0, 0]) });
  await pulledDocument({ title: 'Saved' });
  const created = await pulledDocument({
    title: 'New',
    syncState: 'conflict',
    conflictReason: 'invalid',
    version: 0,
  });
  await putRefusedEdits(db, created);

  expect(Object.fromEntries((await read()).map((item) => [item.title, item.notSaved]))).toEqual({
    Refused: 'changes',
    Saved: null,
    New: 'create',
  });
});

test('reading a list takes no more requests with more documents and people', async () => {
  const requests = [];
  for (const upTo of [3, 30]) {
    while ((await db.documents.count()) < upTo) await ownerGrant(await pulledDocument(), uuidv7());
    requests.push(await countRequests(() => readDocumentList(db, me, 'all')));
  }
  expect(requests[1]).toBe(requests[0]);
});
