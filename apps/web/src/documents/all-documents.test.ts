import 'fake-indexeddb/auto';
import {
  bindUser,
  createDocument,
  setArchived,
  trashDocument,
  type AccessGrantRecord,
  type DocumentRecord,
  type LocalDatabase,
  type ProfileRecord,
} from '@coauthor/sync';
import { uuidv7, type Timestamp, type Uuid } from '@coauthor/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { readAllDocuments } from './all-documents';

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

const titles = async () => (await readAllDocuments(db, me)).map((item) => item.title);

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

  const [item] = await readAllDocuments(db, me);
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

  const items = await readAllDocuments(db, me);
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

  const [item] = await readAllDocuments(db, me);
  expect(item?.ownerName).toBe('Grace Hopper');
});

test('an item carries its id, title and last edited', async () => {
  const id = await pulledDocument({ title: 'Plan', contentEditedAt: '2026-12-08T10:00:00Z' });

  expect(await readAllDocuments(db, me)).toEqual([
    {
      id,
      title: 'Plan',
      ownerName: 'Unknown user',
      lastEdited: '2026-12-08T10:00:00Z',
      isOwner: false,
      collaborators: [],
    },
  ]);
});

test('collaborators exclude the owner, revoked and rejected grants', async () => {
  const id = await pulledDocument();
  const [ben, ana, gone, revoked, rejected] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  await ownerGrant(id, me);
  await ownerGrant(id, ben, { role: 'editor' });
  await ownerGrant(id, ana, { role: 'viewer' });
  await ownerGrant(id, gone, { role: 'viewer' });
  await ownerGrant(id, revoked, { role: 'editor', revokedAt: ago(HOUR) });
  await ownerGrant(id, rejected, { role: 'editor', syncState: 'conflict' });
  await profile(ben, { displayName: 'Ben' });
  await profile(ana, { displayName: 'Ana', avatarUrl: 'https://a.example/a.png' });

  const [item] = await readAllDocuments(db, me);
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

  const items = await readAllDocuments(db, me);
  const owner = (title: string) => items.find((item) => item.title === title)?.isOwner;
  expect(owner('Mine')).toBe(true);
  expect(owner('Theirs')).toBe(false);
  expect(owner('Lost')).toBe(false);
});
