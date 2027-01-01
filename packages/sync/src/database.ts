// The local metadata database (spec §5). One per origin; the signed-in user it belongs to
// is `syncMeta.userId`. The app creates its one instance; there is none here.

import { Dexie, type Table, type Transaction } from 'dexie';
import {
  CONTENT_BASE_STORES,
  CONTENT_STORES,
  CONTENT_UPLOAD_STORES,
  contentAddon,
  type ContentBaseRow,
  type ContentRow,
  type ContentUploadRow,
} from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import {
  isRejectedCreate,
  type AccessGrantKey,
  type AccessGrantRecord,
  type DocumentRecord,
  type DocumentUserStateRecord,
  type OutboxEntry,
  type ProfileRecord,
  type RefusedEdits,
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
  declare readonly refusedEdits: Table<RefusedEdits, Uuid>;
  /** Document content, managed through `@coauthor/editor/persistence` only. */
  declare readonly contents: Table<ContentRow, string>;
  /** What the server has of each content doc, managed through `@coauthor/editor/persistence`. */
  declare readonly contentUploads: Table<ContentUploadRow, string>;
  /** Content from before edits that wait, managed through `@coauthor/editor/persistence`. */
  declare readonly contentBases: Table<ContentBaseRow, string>;

  #upgradedElsewhere = false;
  readonly #upgradeListeners = new Set<() => void>();

  constructor(name: string) {
    super(name, { addons: [contentAddon] });
    // Before a version removes a table or an index: an older app opened after the upgrade makes
    // Dexie put it back, just before that app is shut out (below). Newer apps still work, but
    // can't count on it being gone.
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
    // No upgrade: without a record, content already on the device counts as not uploaded.
    this.version(3).stores({ ...CONTENT_UPLOAD_STORES });
    this.version(4).stores({ refusedEdits: 'id, documentId' });
    // No upgrade: edits of a document without a base merge as they did before.
    this.version(5).stores({ ...CONTENT_BASE_STORES });

    // Once a newer app has upgraded the database, this one must not use it (old tabs design).
    // Dexie would: it reopens a closed database on the next query, and opens a newer one.
    // IndexedDB holds Dexie's version times ten, and Dexie may raise the last digit by itself.
    // `verno`, the app's own version, is read when asked, so a block added later counts.
    const isUpgrade = (nativeVersion: number) => Math.floor(nativeVersion / 10) > this.verno;

    // Open here when the newer app upgrades it. `newVersion` is null for a deletion.
    this.on('versionchange', (event) => {
      if (event.newVersion === null || !isUpgrade(event.newVersion)) return;
      this.#closeForGood();
      // Stops Dexie's own handler, which runs next and would turn reopening back on.
      return false;
    });
    // Opened here after the newer app upgraded it. `true`: on every open.
    this.on(
      'ready',
      () => {
        if (!isUpgrade(this.backendDB().version)) return;
        this.#closeForGood();
        // Rejects the queries waiting for this open.
        throw new Dexie.DatabaseClosedError('A newer version of the app upgraded the database');
      },
      true,
    );
  }

  /**
   * Whether a newer version of the app has upgraded this database. It is then closed for good:
   * every query rejects with Dexie's `DatabaseClosedError`, and only a reload helps.
   */
  get upgradedElsewhere(): boolean {
    return this.#upgradedElsewhere;
  }

  /**
   * Calls `listener` once, when `upgradedElsewhere` becomes true and the database has closed.
   * Returns the unsubscribe.
   */
  onUpgradedElsewhere(listener: () => void): () => void {
    this.#upgradeListeners.add(listener);
    return () => {
      this.#upgradeListeners.delete(listener);
    };
  }

  #closeForGood(): void {
    if (this.#upgradedElsewhere) return;
    this.#upgradedElsewhere = true;
    this.close({ disableAutoOpen: true });
    for (const listener of [...this.#upgradeListeners]) listener();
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
