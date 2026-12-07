import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuidv7 } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { DocumentNotFoundError } from './errors';
import { revokeAccess, shareDocument, transferOwnership } from './grants';
import { outboxEntries, seedDocument, seedGrant, signIn } from './testing';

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

const grantOf = (resourceId: string, principalId: string) =>
  db.accessGrants.get(['document', resourceId, 'user', principalId]);

describe('shareDocument', () => {
  it('creates a grant', async () => {
    const doc = await seedDocument(db);
    const principalId = uuidv7();

    await shareDocument(db, doc.id, principalId, 'commenter');

    const grant = await grantOf(doc.id, principalId);
    expect(grant?.id).toMatch(UUIDV7);
    expect(grant).toEqual({
      id: grant?.id,
      resourceType: 'document',
      resourceId: doc.id,
      principalType: 'user',
      principalId,
      role: 'commenter',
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
      op: 'grant.set',
      entity: 'grant',
      entityId: `${doc.id}:${principalId}`,
      payload: { id: grant?.id, resourceId: doc.id, principalId, role: 'commenter' },
      baseVersion: null,
      attempts: 0,
    });
  });

  it('revives a revoked link grant as a direct one', async () => {
    const doc = await seedDocument(db);
    const principalId = uuidv7();
    const seeded = await seedGrant(db, {
      resourceId: doc.id,
      principalId,
      role: 'viewer',
      revokedAt: '2026-12-02T00:00:00.000Z',
      sourceLinkId: uuidv7(),
      grantedBy: uuidv7(),
    });

    await shareDocument(db, doc.id, principalId, 'editor');

    expect(await db.accessGrants.count()).toBe(1);
    expect(await grantOf(doc.id, principalId)).toEqual({
      ...seeded,
      role: 'editor',
      revokedAt: null,
      sourceLinkId: null,
      grantedBy: userId,
      updatedAt: NOW,
      syncState: 'pending',
    });
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      payload: { id: seeded.id, resourceId: doc.id, principalId, role: 'editor' },
      baseVersion: 2,
    });
  });
});

describe('revokeAccess', () => {
  it('sets revokedAt and keeps the row', async () => {
    const doc = await seedDocument(db);
    const principalId = uuidv7();
    const seeded = await seedGrant(db, { resourceId: doc.id, principalId });

    await revokeAccess(db, doc.id, principalId);

    expect(await grantOf(doc.id, principalId)).toEqual({
      ...seeded,
      revokedAt: NOW,
      updatedAt: NOW,
      syncState: 'pending',
    });
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'grant.revoke',
      entity: 'grant',
      entityId: `${doc.id}:${principalId}`,
      payload: { resourceId: doc.id, principalId },
      baseVersion: 2,
    });
  });
});

describe('transferOwnership', () => {
  it('swaps the roles', async () => {
    const doc = await seedDocument(db);
    const toPrincipalId = uuidv7();
    await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
    await seedGrant(db, {
      resourceId: doc.id,
      principalId: toPrincipalId,
      role: 'viewer',
      sourceLinkId: uuidv7(),
      version: 5,
    });

    await transferOwnership(db, doc.id, toPrincipalId);

    expect(await grantOf(doc.id, userId)).toMatchObject({
      role: 'editor',
      updatedAt: NOW,
      syncState: 'pending',
    });
    expect(await grantOf(doc.id, toPrincipalId)).toMatchObject({
      role: 'owner',
      sourceLinkId: null,
      updatedAt: NOW,
      syncState: 'pending',
    });
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'grant.transferOwnership',
      entity: 'grant',
      entityId: `${doc.id}:${toPrincipalId}`,
      payload: { resourceId: doc.id, toPrincipalId },
      baseVersion: 5,
    });
  });
});

describe('missing rows', () => {
  it.each([
    ['shareDocument', (id: string) => shareDocument(db, id, uuidv7(), 'viewer')],
    ['revokeAccess', (id: string) => revokeAccess(db, id, uuidv7())],
    ['transferOwnership', (id: string) => transferOwnership(db, id, uuidv7())],
  ])('%s throws DocumentNotFoundError for an unknown document', async (_, call) => {
    await expect(call(uuidv7())).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await db.accessGrants.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('revokeAccess throws DocumentNotFoundError with no grant', async () => {
    const doc = await seedDocument(db);

    await expect(revokeAccess(db, doc.id, uuidv7())).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await db.accessGrants.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it.each([
    ['the user', true, false],
    ['the target', false, true],
  ])('transferOwnership throws DocumentNotFoundError without %s grant', async (_, own, target) => {
    const doc = await seedDocument(db);
    const toPrincipalId = uuidv7();
    if (own) await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
    if (target) await seedGrant(db, { resourceId: doc.id, principalId: toPrincipalId });
    const before = await db.accessGrants.toArray();

    await expect(transferOwnership(db, doc.id, toPrincipalId)).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    expect(await db.accessGrants.toArray()).toEqual(before);
    expect(await db.outbox.count()).toBe(0);
  });
});
