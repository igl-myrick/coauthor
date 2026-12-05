// The local metadata database (spec §5). One per origin; the signed-in user it belongs to
// is `syncMeta.userId`. The app creates its one instance; there is none here.

import { Dexie, type Table } from 'dexie';
import type { Uuid } from '@coauthor/shared';
import type {
  AccessGrantKey,
  AccessGrantRecord,
  DocumentRecord,
  DocumentUserStateRecord,
  OutboxEntry,
  ProfileRecord,
  SyncMeta,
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

  constructor(name: string) {
    super(name);
    // `starred` and `archived` are not indexed: IndexedDB cannot index booleans (spec §5).
    this.version(1).stores({
      documents: 'id, changeSeq, contentEditedAt, deletedAt, purgedAt, syncState',
      accessGrants:
        '[resourceType+resourceId+principalType+principalId], id, [resourceType+resourceId], principalId, syncState',
      documentUserState: '[userId+documentId], userId, lastOpenedAt, syncState',
      profiles: 'id',
      outbox: 'mutationId, createdAt, [entity+entityId+op]',
      syncMeta: 'key',
    });
  }
}

export function createLocalDatabase(name: string): LocalDatabase {
  return new LocalDatabase(name);
}
