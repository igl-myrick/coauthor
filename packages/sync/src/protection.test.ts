import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { UserChangedError } from './errors';
import { createDocument, purgeDocument, renameDocument } from './documents';
import { leaveDocument, shareDocument, transferOwnership } from './grants';
import { assertUser, isGrantProtected, protectedRows } from './protection';
import { outboxEntries, seedDocument, seedGrant, signIn } from './testing';
import { setStarred } from './userState';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
});

afterEach(async () => {
  await db.delete();
});

/** A document the user owns, synced, with a grant for `other`. */
async function sharedDocument(): Promise<{ id: Uuid; other: Uuid }> {
  const doc = await seedDocument(db);
  const other = uuidv7();
  await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
  await seedGrant(db, { resourceId: doc.id, principalId: other });
  return { id: doc.id, other };
}

describe('protectedRows', () => {
  it('protects nothing for an empty outbox', async () => {
    const p = await protectedRows(db, userId);

    expect(p.documents.size + p.allGrantsOf.size + p.grants.size + p.userStates.size).toBe(0);
  });

  it('a document entry protects the document only', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Renamed');

    const p = await protectedRows(db, userId);

    expect(p.documents).toEqual(new Set([id]));
    expect(p.userStates.has(id)).toBe(false);
    expect(isGrantProtected(p, id, userId)).toBe(false);
  });

  it('a create also protects its owner grant', async () => {
    const id = await createDocument(db, { title: 'Plan' });

    const p = await protectedRows(db, userId);

    expect(p.documents.has(id)).toBe(true);
    expect(isGrantProtected(p, id, userId)).toBe(true);
    expect(isGrantProtected(p, id, uuidv7())).toBe(false);
  });

  it('purge and leave protect the document, all its grants and the state row', async () => {
    const purged = await sharedDocument();
    const left = await sharedDocument();
    await purgeDocument(db, purged.id);
    await leaveDocument(db, left.id);

    const p = await protectedRows(db, userId);

    for (const { id, other } of [purged, left]) {
      expect(p.documents.has(id)).toBe(true);
      expect(p.userStates.has(id)).toBe(true);
      expect(isGrantProtected(p, id, other)).toBe(true);
      expect(isGrantProtected(p, id, uuidv7())).toBe(true);
    }
  });

  it('a grant entry protects the grant it names', async () => {
    const { id, other } = await sharedDocument();
    const third = uuidv7();
    await shareDocument(db, id, third, 'viewer');

    const p = await protectedRows(db, userId);

    expect(isGrantProtected(p, id, third)).toBe(true);
    expect(isGrantProtected(p, id, other)).toBe(false);
    expect(isGrantProtected(p, id, userId)).toBe(false);
    expect(p.documents.has(id)).toBe(false);
  });

  it('a transfer protects both grants', async () => {
    const { id, other } = await sharedDocument();
    await transferOwnership(db, id, other);

    const p = await protectedRows(db, userId);

    expect(isGrantProtected(p, id, other)).toBe(true);
    expect(isGrantProtected(p, id, userId)).toBe(true);
    expect(isGrantProtected(p, id, uuidv7())).toBe(false);
  });

  it('a state entry protects only the state row', async () => {
    const { id } = await sharedDocument();
    await setStarred(db, id, true);

    const p = await protectedRows(db, userId);

    expect(p.userStates).toEqual(new Set([id]));
    expect(p.documents.has(id)).toBe(false);
    expect(isGrantProtected(p, id, userId)).toBe(false);
  });

  it('except leaves out the given entries', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Renamed');
    await setStarred(db, id, true);
    const [rename] = await outboxEntries(db);

    const p = await protectedRows(db, userId, new Set([rename!.mutationId]));

    expect(p.documents.has(id)).toBe(false);
    expect(p.userStates.has(id)).toBe(true);
  });
});

describe('assertUser', () => {
  it('passes for the signed-in user', async () => {
    await expect(assertUser(db, userId)).resolves.toBeUndefined();
  });

  it('throws UserChangedError for another user or none', async () => {
    await expect(assertUser(db, uuidv7())).rejects.toBeInstanceOf(UserChangedError);
    await db.syncMeta.delete('userId');
    await expect(assertUser(db, userId)).rejects.toBeInstanceOf(UserChangedError);
  });
});
