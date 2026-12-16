// What every repository call reads first: the signed-in user and the call's time, and how
// a changed row's sync state is set.

import type { Timestamp, Uuid } from '@coauthor/shared';
import type { LocalDatabase } from './database';
import { NotSignedInError } from './errors';
import {
  isRejectedCreate,
  type DocumentRecord,
  type DocumentSyncFields,
  type SyncFields,
} from './records';

/**
 * The signed-in user on this device (`syncMeta.userId`), or `undefined`. Reads only the
 * local database. The one place that reads it: every other check goes through this.
 */
export async function signedInUserId(db: LocalDatabase): Promise<Uuid | undefined> {
  const meta = await db.syncMeta.get('userId');
  return meta?.key === 'userId' ? meta.value : undefined;
}

/** The signed-in user. Call it inside the transaction, which must include `syncMeta`. */
export async function currentUserId(db: LocalDatabase): Promise<Uuid> {
  const userId = await signedInUserId(db);
  if (userId === undefined) throw new NotSignedInError();
  return userId;
}

/** The call's time, read once and used for every timestamp the call writes. */
export function timestamp(): Timestamp {
  return new Date().toISOString();
}

/**
 * The sync fields of a row a call changes: `'pending'`, unless it is a document whose create
 * the server rejected, which stays in `'conflict'` with its reason until Retry or Discard
 * (spec §6.3). Grants and state rows pass nothing.
 */
export function pending(): SyncFields;
export function pending(document: DocumentRecord): DocumentSyncFields;
export function pending(document?: DocumentRecord): DocumentSyncFields {
  if (document === undefined || !isRejectedCreate(document)) return { syncState: 'pending' };
  return document.conflictReason === undefined
    ? { syncState: 'conflict' }
    : { syncState: 'conflict', conflictReason: document.conflictReason };
}

/** The row with these sync fields, and without a reason left from before. */
export function withSync<T extends DocumentSyncFields>(
  row: T,
  fields: Pick<T, 'syncState'> & Pick<DocumentSyncFields, 'conflictReason'>,
): T {
  const next: T = { ...row, ...fields };
  if (fields.conflictReason === undefined) delete next.conflictReason;
  return next;
}

/** The outbox `entityId` of a grant entry. */
export function grantEntityId(resourceId: Uuid, principalId: Uuid): string {
  return `${resourceId}:${principalId}`;
}
