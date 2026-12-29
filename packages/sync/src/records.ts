// What the local database stores (spec §5, §6.1): the server rows in camelCase, plus the
// client-only sync fields. Derived from the wire types in `packages/shared`, so a column
// added there reaches these types without an edit here.

import type {
  AccessGrantRow,
  CamelKeys,
  DocumentKind,
  DocumentRow,
  DocumentUserStateRow,
  MutationOp,
  MutationPayloads,
  ProfileRow,
  RejectionReason,
  Timestamp,
  Uuid,
} from '@coauthor/shared';

export type SyncState = 'synced' | 'pending';
export type SyncFields = { syncState: SyncState };

/**
 * `'conflict'` is only for a document whose create the server rejected, with the reason in
 * `conflictReason` (spec §6.3). Test for one with `isRejectedCreate`.
 */
export type DocumentSyncFields = {
  syncState: SyncState | 'conflict';
  conflictReason?: RejectionReason;
};

export type DocumentRecord = CamelKeys<DocumentRow> & DocumentSyncFields;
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

/**
 * An op whose rejection can be recorded. A rejected create is its document, and an open
 * the server rejected lost nothing.
 */
export type RejectableOp = Exclude<MutationOp, 'document.create' | 'userState.touch'>;

/** A change the server rejected, until the user dismisses it (spec §6.3), typed per op. */
export type RejectedChange = {
  [Op in RejectableOp]: {
    mutationId: Uuid;
    documentId: Uuid;
    op: Op;
    payload: MutationPayloads[Op];
    reason: RejectionReason;
    /** When the user made it: its outbox entry's `createdAt`. */
    changedAt: Timestamp;
  };
}[RejectableOp];

/** A role that can no longer write the content, or the comments. */
export type LoweredRole = 'viewer' | 'commenter';

/**
 * Edits the server refused because the user's role was lowered (refused edits design), until the
 * user saves, discards or dismisses them. Only on this device.
 */
export type RefusedEdits = {
  id: Uuid;
  documentId: Uuid;
  kind: DocumentKind;
  role: LoweredRole;
  refusedAt: Timestamp;
  /** An encoded copy (`encodeCopy`); null for comments, or when copying is off. */
  copy: Uint8Array | null;
  /** The user's own new comments that were lost. 0 for content. */
  comments: number;
};

/**
 * Whether the server rejected this document's create, so it has never had it. A local
 * create starts at version 0 and a server row at 1. `conflict` alone isn't enough: an
 * older version of the app put it on documents the server has.
 */
export function isRejectedCreate(
  document: Pick<DocumentRecord, 'syncState' | 'version'> | null | undefined,
): boolean {
  return document?.syncState === 'conflict' && document.version === 0;
}

/** The sync cursor, and the signed-in user the database belongs to (spec §5). */
export type SyncMeta = { key: 'cursor'; value: number } | { key: 'userId'; value: Uuid };

/** A grant's local key: the server's unique (resource, principal), not its `id` (spec §5). */
export type AccessGrantKey = [
  resourceType: 'document',
  resourceId: Uuid,
  principalType: 'user',
  principalId: Uuid,
];
