import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import type { AccessGrantRecord, LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { putGrant } from '../test/seed';
import { readLinkUse } from './link-use';

let db: LocalDatabase;
const documentId = uuidv7();
const linkId = uuidv7();

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await db.delete();
});

/** A grant on `resourceId`, changed by `over`. */
async function grant(over: Partial<AccessGrantRecord> = {}, resourceId: Uuid = documentId) {
  const principalId = uuidv7();
  await putGrant(db, resourceId, principalId, 'viewer');
  await db.accessGrants.update(['document', resourceId, 'user', principalId], over);
}

test('counts the people each link gave access, as a revoke would find them', async () => {
  const otherLink = uuidv7();
  await grant({ sourceLinkId: linkId });
  await grant({ sourceLinkId: linkId });
  await grant({ sourceLinkId: otherLink });
  await grant(); // direct
  await grant({ sourceLinkId: linkId, revokedAt: '2026-12-10T00:00:00Z' });
  await grant({ sourceLinkId: linkId, syncState: 'conflict' });
  await grant({ sourceLinkId: linkId }, uuidv7());

  const { joined, grantsPending } = await readLinkUse(db, documentId);

  expect([...joined]).toEqual(
    expect.arrayContaining([
      [linkId, 2],
      [otherLink, 1],
    ]),
  );
  expect(joined.size).toBe(2);
  expect(grantsPending).toBe(false);
});

test("says when a grant on this document hasn't synced, but not for another's", async () => {
  await grant({ syncState: 'pending' }, uuidv7());
  expect((await readLinkUse(db, documentId)).grantsPending).toBe(false);
  await grant({ syncState: 'pending' });
  expect((await readLinkUse(db, documentId)).grantsPending).toBe(true);
});
