import 'fake-indexeddb/auto';
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import type { AccessGrantRecord, LocalDatabase, ProfileRecord } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { putDocument } from '../test/seed';
import { isCollaboratorGrant, readDocumentCollaborators } from './collaborators';

let db: LocalDatabase;
let documentId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  documentId = (await putDocument(db)).id;
});

afterEach(async () => {
  await db.delete();
});

const AT = '2026-12-01T09:00:00.000Z';

async function grant(
  principalId: Uuid,
  role: Role,
  overrides: Partial<AccessGrantRecord> = {},
): Promise<AccessGrantRecord> {
  const row: AccessGrantRecord = {
    id: uuidv7(),
    resourceType: 'document',
    resourceId: documentId,
    principalType: 'user',
    principalId,
    role,
    sourceLinkId: null,
    grantedBy: null,
    createdAt: AT,
    updatedAt: AT,
    revokedAt: null,
    version: 1,
    changeSeq: 1,
    syncState: 'synced',
    ...overrides,
  };
  await db.accessGrants.put(row);
  return row;
}

async function profile(id: Uuid, displayName: string, overrides: Partial<ProfileRecord> = {}) {
  await db.profiles.put({
    id,
    displayName,
    email: `${displayName.toLowerCase()}@example.com`,
    avatarUrl: null,
    createdAt: AT,
    updatedAt: AT,
    changeSeq: 1,
    deletedAt: null,
    ...overrides,
  });
}

test('a revoked grant is not a collaborator; a rejected one is listed but is not a collaborator', async () => {
  const [owner, revoked, rejected] = [uuidv7(), uuidv7(), uuidv7()];
  const ownerGrant = await grant(owner, 'owner');
  const revokedGrant = await grant(revoked, 'editor', { revokedAt: AT });
  const rejectedGrant = await grant(rejected, 'viewer', {
    syncState: 'conflict',
    conflictReason: 'invalid',
  });

  expect(isCollaboratorGrant(ownerGrant)).toBe(true);
  expect(isCollaboratorGrant(revokedGrant)).toBe(false);
  expect(isCollaboratorGrant(rejectedGrant)).toBe(false);

  const entries = await readDocumentCollaborators(db, documentId);
  expect(entries.map((e) => [e.principalId, e.syncState])).toEqual([
    [owner, 'synced'],
    [rejected, 'conflict'],
  ]);
});

test('owner first, then by name, unknown last', async () => {
  const [owner, zed, ana, unknown] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  await profile(owner, 'Zoe');
  await profile(zed, 'Zed');
  await profile(ana, 'Ana');
  await grant(unknown, 'viewer');
  await grant(zed, 'editor');
  await grant(owner, 'owner');
  await grant(ana, 'commenter');

  const entries = await readDocumentCollaborators(db, documentId);
  expect(entries.map((e) => e.principalId)).toEqual([owner, ana, zed, unknown]);
  expect(entries[1]).toEqual({
    principalId: ana,
    role: 'commenter',
    person: { id: ana, displayName: 'Ana', avatarUrl: null },
    email: 'ana@example.com',
    syncState: 'synced',
  });
});

test('a tombstoned or missing profile is an unknown person', async () => {
  const [gone, missing] = [uuidv7(), uuidv7()];
  await profile(gone, 'Unknown user', { deletedAt: AT, email: null });
  await grant(gone, 'editor');
  await grant(missing, 'viewer');

  const entries = await readDocumentCollaborators(db, documentId);
  expect(entries.map((e) => [e.person, e.email])).toEqual([
    [null, null],
    [null, null],
  ]);
});
