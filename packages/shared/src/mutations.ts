// Mutation ops and the push envelopes of `apply_mutations` (spec §6.2, §6.3).
//
// Envelopes are snake_case; op payloads keep camelCase keys, because the client writes
// them (maintainer decision "Wire format", spec §12).

import type {
  AccessGrantRow,
  DocumentRow,
  DocumentUserStateRow,
  Role,
  Timestamp,
  Uuid,
} from './rows';

type StarredChange = { starred: boolean; starredChangedAt: Timestamp };
type ArchivedChange = { archived: boolean; archivedChangedAt: Timestamp };
type Absent<T> = { [K in keyof T]?: never };

/** The payload of each op, keyed by op name (spec §6.2). */
export type MutationPayloads = {
  'document.create': { id: Uuid; title: string; allowCopies: boolean; ownerGrantId: Uuid };
  'document.update': { id: Uuid; patch: { title?: string; allowCopies?: boolean } };
  'document.trash': { id: Uuid };
  'document.restore': { id: Uuid };
  'document.purge': { id: Uuid };
  /** Never gives the owner role: that changes only through `grant.transferOwnership`. */
  'grant.set': {
    id: Uuid;
    resourceId: Uuid;
    principalId: Uuid;
    role: Exclude<Role, 'owner'>;
  };
  'grant.revoke': { resourceId: Uuid; principalId: Uuid };
  'grant.leave': { resourceId: Uuid };
  'grant.transferOwnership': { resourceId: Uuid; toPrincipalId: Uuid };
  /** Each of starred and archived travels with its `*ChangedAt`; at least one is set. */
  'userState.set': { documentId: Uuid } & (
    | (StarredChange & Absent<ArchivedChange>)
    | (ArchivedChange & Absent<StarredChange>)
    | (StarredChange & ArchivedChange)
  );
  'userState.touch': { documentId: Uuid; openedAt: Timestamp };
};

export type MutationOp = keyof MutationPayloads;

export const MUTATION_OPS = [
  'document.create',
  'document.update',
  'document.trash',
  'document.restore',
  'document.purge',
  'grant.set',
  'grant.revoke',
  'grant.leave',
  'grant.transferOwnership',
  'userState.set',
  'userState.touch',
] as const satisfies readonly MutationOp[];

/** Why the server rejected a mutation (spec §6.3). */
export type RejectionReason =
  'forbidden' | 'not_found' | 'trashed' | 'purged' | 'owner_rule' | 'invalid';

/** One entry of a push batch: `{ mutation_id, op, payload, base_version }`. */
export type PushEntry = {
  [Op in MutationOp]: {
    mutation_id: Uuid;
    op: Op;
    payload: MutationPayloads[Op];
    base_version: number | null;
  };
}[MutationOp];

/** The argument of `apply_mutations`: at most 100 entries, applied in order. */
export type PushBatch = PushEntry[];

/** The row each op's result carries: the server row of the entity the op names. */
export type MutationRows = {
  [Op in MutationOp]: Op extends `document.${string}`
    ? DocumentRow
    : Op extends `grant.${string}`
      ? AccessGrantRow
      : DocumentUserStateRow;
};

/**
 * One push result, in the same order as the batch. Applied or rejected, it carries the
 * current server row, or `null` when the caller can no longer see it (spec §6.3).
 */
export type PushResult<Op extends MutationOp = MutationOp> =
  | { mutation_id: Uuid; status: 'applied'; reason?: never; row: MutationRows[Op] | null }
  | {
      mutation_id: Uuid;
      status: 'rejected';
      reason: RejectionReason;
      row: MutationRows[Op] | null;
    };

/** What `apply_mutations` returns. */
export type PushResults = PushResult[];
