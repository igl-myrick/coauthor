// The local metadata database (spec §5). One per origin; the signed-in user it belongs to
// is `syncMeta.userId`. The app creates its one instance; there is none here.

import { Dexie, type Table, type Transaction } from 'dexie';
import { CONTENT_STORES, contentAddon, type ContentRow } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import {
  isRejectedCreate,
  type AccessGrantKey,
  type AccessGrantRecord,
  type DocumentRecord,
  type DocumentUserStateRecord,
  type OutboxEntry,
  type ProfileRecord,
  type RejectedChange,
  type DocumentSyncFields,
  type SyncMeta,
} from './records';

export class LocalDatabase extends Dexie {
  // `declare`, not `!`: with target ES2022, class fields are defined after `super()` and
  // would overwrite the tables Dexie sets up in `stores()`.
  declare readonly documents: Table<DocumentRecord, Uuid>;
  declare readonly accessGrants: Table<AccessGrantRecord, AccessGrantKey>;
  declare readonly documentUserState: Table<DocumentUserStateRecord, [Uuid, Uuid]>;
  declare readonly profiles: Table<ProfileRecord, Uuid>;
  declare readonly outbox: Table<OutboxEntry, Uuid>;
  declare readonly syncMeta: Table<SyncMeta, SyncMeta['key']>;
  declare readonly rejectedChanges: Table<RejectedChange, Uuid>;
  /** Document content, managed through `@coauthor/editor/persistence` only. */
  declare readonly contents: Table<ContentRow, string>;

  constructor(name: string) {
    super(name, { addons: [contentAddon] });
    // `starred` and `archived` are not indexed: IndexedDB cannot index booleans (spec §5).
    // Document content lives here too, so clearing it can join the transaction that removes
    // a document's metadata (ADR 0005). `CONTENT_STORES` adds the content table, and `y-dexie`
    // adds a table for its updates.
    this.version(1).stores({
      documents: 'id, changeSeq, contentEditedAt, deletedAt, purgedAt, syncState',
      accessGrants:
        '[resourceType+resourceId+principalType+principalId], id, [resourceType+resourceId], principalId, syncState',
      documentUserState: '[userId+documentId], userId, lastOpenedAt, syncState',
      profiles: 'id',
      outbox: 'mutationId, createdAt, [entity+entityId+op]',
      syncMeta: 'key',
      ...CONTENT_STORES,
    });
    // Rejected changes get their own table, and `conflict` is left to rejected creates.
    this.version(2)
      .stores({ rejectedChanges: 'mutationId, documentId' })
      .upgrade(clearOldConflicts);
  }
}

/**
 * Version 1 marked any row `conflict` without saying which change was rejected, and nothing
 * cleared it. Those become `synced`. A rejected create stays, and its owner grant waits for
 * Retry as `pending`.
 */
async function clearOldConflicts(tx: Transaction): Promise<void> {
  const documents = tx.table<DocumentRecord, Uuid>('documents');
  const rejectedCreates = new Set<Uuid>();
  const clear = (row: DocumentSyncFields, syncState: 'synced' | 'pending') => {
    row.syncState = syncState;
    delete row.conflictReason;
  };
  const inConflict = <T, K>(table: Table<T, K>) => table.where('syncState').equals('conflict');

  await inConflict(documents).modify((row) => {
    if (isRejectedCreate(row)) rejectedCreates.add(row.id);
    else clear(row, 'synced');
  });
  await inConflict(tx.table<AccessGrantRecord, AccessGrantKey>('accessGrants')).modify((row) => {
    clear(row, rejectedCreates.has(row.resourceId) ? 'pending' : 'synced');
  });
  await inConflict(tx.table<DocumentUserStateRecord>('documentUserState')).modify((row) => {
    clear(row, rejectedCreates.has(row.documentId) ? 'pending' : 'synced');
  });
  // Documents version 1 waited for, to mark them `conflict`.
  await tx.table('syncMeta').delete('restoreConflicts');
}

export function createLocalDatabase(name: string): LocalDatabase {
  return new LocalDatabase(name);
}
