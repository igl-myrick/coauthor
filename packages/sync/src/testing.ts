// Test fixtures for this package's tests. Not exported from `index.ts`.

import { uuidv7, type Uuid } from '@coauthor/shared';
import type { LocalDatabase } from './database';
import type {
  AccessGrantRecord,
  DocumentRecord,
  DocumentUserStateRecord,
  OutboxEntry,
} from './records';

const SEEDED_AT = '2026-12-01T09:00:00.000Z';

/** Signs a user in on `db`; returns the user ID. */
export async function signIn(db: LocalDatabase, userId: Uuid = uuidv7()): Promise<Uuid> {
  await db.syncMeta.put({ key: 'userId', value: userId });
  return userId;
}

/** A synced document at `version: 3`. */
export async function seedDocument(
  db: LocalDatabase,
  overrides: Partial<DocumentRecord> = {},
): Promise<DocumentRecord> {
  const row: DocumentRecord = {
    id: uuidv7(),
    title: 'Notes',
    allowCopies: true,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    contentEditedAt: null,
    deletedAt: null,
    deletedBy: null,
    purgedAt: null,
    version: 3,
    changeSeq: 10,
    syncState: 'synced',
    ...overrides,
  };
  await db.documents.put(row);
  return row;
}

/** A synced editor grant at `version: 2`. */
export async function seedGrant(
  db: LocalDatabase,
  overrides: Partial<AccessGrantRecord> & { resourceId: Uuid; principalId: Uuid },
): Promise<AccessGrantRecord> {
  const row: AccessGrantRecord = {
    id: uuidv7(),
    resourceType: 'document',
    principalType: 'user',
    role: 'editor',
    sourceLinkId: null,
    grantedBy: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    revokedAt: null,
    version: 2,
    changeSeq: 11,
    syncState: 'synced',
    ...overrides,
  };
  await db.accessGrants.put(row);
  return row;
}

/** A synced state row: not starred, not archived, never opened, unless overridden. */
export async function seedUserState(
  db: LocalDatabase,
  overrides: Partial<DocumentUserStateRecord> & { userId: Uuid; documentId: Uuid },
): Promise<DocumentUserStateRecord> {
  const row: DocumentUserStateRecord = {
    starred: false,
    starredChangedAt: null,
    archived: false,
    archivedChangedAt: null,
    lastOpenedAt: null,
    changeSeq: 12,
    syncState: 'synced',
    ...overrides,
  };
  await db.documentUserState.put(row);
  return row;
}

/** Every outbox entry, oldest first. */
export function outboxEntries(db: LocalDatabase): Promise<OutboxEntry[]> {
  return db.outbox.orderBy('createdAt').toArray();
}
