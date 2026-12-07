// What the local database stores (spec §5, §6.1): the server rows in camelCase, plus the
// client-only sync fields. Derived from the wire types in `packages/shared`, so a column
// added there reaches these types without an edit here.

import type {
  AccessGrantRow,
  CamelKeys,
  DocumentRow,
  DocumentUserStateRow,
  MutationOp,
  MutationPayloads,
  ProfileRow,
  RejectionReason,
  Timestamp,
  Uuid,
} from '@coauthor/shared';

export type SyncState = 'synced' | 'pending' | 'conflict';

/** `conflictReason` is set only while `syncState` is `'conflict'` (spec §6.3). */
export type SyncFields = { syncState: SyncState; conflictReason?: RejectionReason };

export type DocumentRecord = CamelKeys<DocumentRow> & SyncFields;
export type AccessGrantRecord = CamelKeys<AccessGrantRow> & SyncFields;
export type DocumentUserStateRecord = CamelKeys<DocumentUserStateRow> & SyncFields;

/** No sync fields: the client never writes profiles. */
export type ProfileRecord = CamelKeys<ProfileRow>;

export type OutboxEntity = 'document' | 'grant' | 'userState';

type EntityOf<Op extends MutationOp> = Op extends `${infer E extends OutboxEntity}.${string}`
  ? E
  : never;

/** One not-yet-applied mutation (spec §6.1), typed per op. */
export type OutboxEntry = {
  [Op in MutationOp]: {
    mutationId: Uuid;
    op: Op;
    entity: EntityOf<Op>;
    /** Which local row the entry is for; its meaning per op is set by the repository functions. */
    entityId: string;
    payload: MutationPayloads[Op];
    baseVersion: number | null;
    createdAt: Timestamp;
    attempts: number;
    lastError?: string;
  };
}[MutationOp];

/** A document a rejected purge or leave brings back; the pull that returns it marks it `conflict`. */
export type RestoreConflict = { documentId: Uuid; reason: RejectionReason };

/** The sync cursor, the signed-in user the database belongs to (spec §5), and pending restores. */
export type SyncMeta =
  | { key: 'cursor'; value: number }
  | { key: 'userId'; value: Uuid }
  | { key: 'restoreConflicts'; value: RestoreConflict[] };

/** A grant's local key: the server's unique (resource, principal), not its `id` (spec §5). */
export type AccessGrantKey = [
  resourceType: 'document',
  resourceId: Uuid,
  principalType: 'user',
  principalId: Uuid,
];
