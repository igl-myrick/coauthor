// Synced rows for tests, shaped like `packages/sync`'s own test seeds.
import { CONTENT_FIELD, encodeCopy } from '@coauthor/editor';
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import type {
  DocumentRecord,
  LocalDatabase,
  RefusedEdits,
  RejectableOp,
  RejectedChange,
} from '@coauthor/sync';
import * as Y from 'yjs';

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

/** A change to a document that the server rejected. Returns its `mutationId`. */
export async function putRejectedChange<Op extends RejectableOp>(
  db: LocalDatabase,
  documentId: Uuid,
  change: Pick<Extract<RejectedChange, { op: Op }>, 'op' | 'payload' | 'reason'> & {
    changedAt?: string;
  },
): Promise<Uuid> {
  const mutationId = uuidv7();
  // The cast keeps `op` paired with its payload, which TypeScript cannot follow here.
  await db.rejectedChanges.put({
    mutationId,
    documentId,
    changedAt: SEEDED_AT,
    ...change,
  } as unknown as RejectedChange);
  return mutationId;
}

/** A rejected rename: the plainest rejected change. Returns its `mutationId`. */
export function putRejectedRename(
  db: LocalDatabase,
  documentId: Uuid,
  title: string,
  changedAt?: string,
): Promise<Uuid> {
  return putRejectedChange(db, documentId, {
    op: 'document.update',
    payload: { id: documentId, patch: { title } },
    reason: 'forbidden',
    ...(changedAt === undefined ? {} : { changedAt }),
  });
}

/** An encoded copy (`encodeCopy`) holding one paragraph of `text`. */
export function copyHolding(text: string): Uint8Array {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(CONTENT_FIELD).insert(0, [paragraph]);
  const copy = encodeCopy(doc);
  doc.destroy();
  return copy;
}

/** Edits to a document's content that the server refused; without a kept copy unless given one. */
export async function putRefusedEdits(
  db: LocalDatabase,
  documentId: Uuid,
  overrides: Partial<RefusedEdits> = {},
): Promise<RefusedEdits> {
  const edits: RefusedEdits = {
    id: uuidv7(),
    documentId,
    kind: 'content',
    role: 'viewer',
    refusedAt: SEEDED_AT,
    copy: null,
    comments: 0,
    ...overrides,
  };
  await db.refusedEdits.put(edits);
  return edits;
}
