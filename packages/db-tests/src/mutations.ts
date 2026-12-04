import type {
  AccessGrantRow,
  DocumentRow,
  DocumentUserStateRow,
  MutationOp,
  MutationPayloads,
  ProfileRow,
  PullPage,
  PullResponse,
  PushBatch,
  PushEntry,
  PushResults,
} from '@coauthor/shared';
import { asUser, newId, sql } from './harness';

/** Sends one batch to apply_mutations as `userId`, in one committed transaction. */
export async function applyAs(userId: string, batch: PushBatch): Promise<PushResults> {
  const [r] = await asUser(
    userId,
    (tx) =>
      tx<{ results: PushResults }[]>`
        select public.apply_mutations(${JSON.stringify(batch)}::text::jsonb) as results`,
  );
  return r!.results;
}

/** Builds a push entry with a fresh UUIDv7 mutation_id. */
export async function mutation<Op extends MutationOp>(
  op: Op,
  payload: MutationPayloads[Op],
  baseVersion: number | null = null,
): Promise<PushEntry> {
  // A generic Op cannot be matched to one member of the PushEntry union; op and payload
  // agree by this function's signature.
  return { mutation_id: await newId(), op, payload, base_version: baseVersion } as PushEntry;
}

/**
 * Builds a push entry the shared types forbid (an unknown op, a payload of the wrong
 * shape), to test how the server rejects one.
 */
export async function malformedMutation(
  op: string,
  payload: unknown,
  baseVersion: number | null = null,
): Promise<PushEntry> {
  const entry = { mutation_id: await newId(), op, payload, base_version: baseVersion };
  return entry as unknown as PushEntry;
}

/** The sync clock's current value: a cursor that has seen every committed change. */
export async function currentCursor(): Promise<number> {
  const [r] = await sql<{ seq: string }[]>`select seq::text from public.sync_clock`;
  return Number(r!.seq);
}

/** Calls pull_changes as `userId`. */
export async function pullAs(
  userId: string,
  cursor: number | bigint,
  limit?: number,
): Promise<PullResponse> {
  const [r] = await asUser(userId, (tx) =>
    limit === undefined
      ? tx<
          { page: PullResponse }[]
        >`select public.pull_changes(${cursor.toString()}::bigint) as page`
      : tx<{ page: PullResponse }[]>`
          select public.pull_changes(${cursor.toString()}::bigint, ${limit}) as page`,
  );
  return r!.page;
}

const keyOf = {
  documents: (row: DocumentRow) => row.id,
  grants: (row: AccessGrantRow) => row.id,
  user_state: (row: DocumentUserStateRow) => row.document_id,
  profiles: (row: ProfileRow) => row.id,
};

/** Replaces rows in `into` by key, keeping first-seen order. */
function mergeRows<Row>(into: Map<string, Row>, rows: Row[], key: (row: Row) => string): void {
  for (const row of rows) into.set(key(row), row);
}

/** Pulls page after page until has_more is false; later rows replace earlier ones. */
export async function pullAllAs(
  userId: string,
  cursor: number | bigint,
  limit?: number,
): Promise<PullPage> {
  const documents = new Map<string, DocumentRow>();
  const grants = new Map<string, AccessGrantRow>();
  const userState = new Map<string, DocumentUserStateRow>();
  const profiles = new Map<string, ProfileRow>();
  const removed = new Set<string>();
  let next = Number(cursor);
  for (;;) {
    const page = await pullAs(userId, next, limit);
    if ('reset_required' in page) throw new Error('unexpected reset_required');
    mergeRows(documents, page.documents, keyOf.documents);
    mergeRows(grants, page.grants, keyOf.grants);
    mergeRows(userState, page.user_state, keyOf.user_state);
    mergeRows(profiles, page.profiles, keyOf.profiles);
    page.removed.forEach((id) => removed.add(id));
    next = page.cursor;
    if (!page.has_more) break;
  }
  return {
    documents: [...documents.values()],
    grants: [...grants.values()],
    user_state: [...userState.values()],
    profiles: [...profiles.values()],
    removed: [...removed],
    cursor: next,
    has_more: false,
  };
}
