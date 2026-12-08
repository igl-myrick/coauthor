// Synced rows for tests, shaped like `packages/sync`'s own test seeds.
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';

const SEEDED_AT = '2026-12-01T09:00:00.000Z';

/** A synced document row. */
export async function putDocument(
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

/** A synced direct grant of `role` on a document. */
export async function putGrant(
  db: LocalDatabase,
  documentId: Uuid,
  principalId: Uuid,
  role: Role,
  revokedAt: string | null = null,
): Promise<void> {
  await db.accessGrants.put({
    id: uuidv7(),
    resourceType: 'document',
    resourceId: documentId,
    principalType: 'user',
    principalId,
    role,
    sourceLinkId: null,
    grantedBy: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    revokedAt,
    version: 2,
    changeSeq: 11,
    syncState: 'synced',
  });
}
