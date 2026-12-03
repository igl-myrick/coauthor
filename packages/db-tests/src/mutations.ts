import { asUser, newId, sql } from './harness';

export type MutationInput = {
  mutationId: string;
  op: string;
  payload: Record<string, unknown>;
  baseVersion: number | null;
};

export type Reason = 'forbidden' | 'not_found' | 'trashed' | 'purged' | 'owner_rule' | 'invalid';

export type MutationResult = {
  mutationId: string;
  status: 'applied' | 'rejected';
  reason?: Reason;
  row: Record<string, unknown> | null;
};

type WireResult = {
  mutation_id: string;
  status: 'applied' | 'rejected';
  reason?: Reason;
  row: Record<string, unknown> | null;
};

/** Sends one batch to apply_mutations as `userId`, in one committed transaction. */
export async function applyAs(userId: string, batch: MutationInput[]): Promise<MutationResult[]> {
  const wire = batch.map((m) => ({
    mutation_id: m.mutationId,
    op: m.op,
    payload: m.payload,
    base_version: m.baseVersion,
  }));
  const [r] = await asUser(
    userId,
    (tx) =>
      tx<{ results: WireResult[] }[]>`
        select public.apply_mutations(${JSON.stringify(wire)}::text::jsonb) as results`,
  );
  return r!.results.map(({ mutation_id, status, reason, row }) => ({
    mutationId: mutation_id,
    status,
    ...(reason === undefined ? {} : { reason }),
    row,
  }));
}

/** Builds a mutation with a fresh UUIDv7 mutationId. */
export async function mutation(
  op: string,
  payload: Record<string, unknown>,
  baseVersion: number | null = null,
): Promise<MutationInput> {
  return { mutationId: await newId(), op, payload, baseVersion };
}

type Row = Record<string, unknown>;

export type PullPage = {
  documents: Row[];
  grants: Row[];
  user_state: Row[];
  profiles: Row[];
  removed: string[];
  cursor: number;
  has_more: boolean;
};

export type PullResult = PullPage | { reset_required: true };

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
): Promise<PullResult> {
  const [r] = await asUser(userId, (tx) =>
    limit === undefined
      ? tx<{ page: PullResult }[]>`select public.pull_changes(${cursor.toString()}::bigint) as page`
      : tx<{ page: PullResult }[]>`
          select public.pull_changes(${cursor.toString()}::bigint, ${limit}) as page`,
  );
  return r!.page;
}

function keyOf(kind: 'documents' | 'grants' | 'user_state' | 'profiles', row: Row): string {
  return kind === 'user_state' ? String(row.document_id) : String(row.id);
}

/** Pulls page after page until has_more is false; later rows replace earlier ones. */
export async function pullAllAs(
  userId: string,
  cursor: number | bigint,
  limit?: number,
): Promise<PullPage> {
  const merged: PullPage = {
    documents: [],
    grants: [],
    user_state: [],
    profiles: [],
    removed: [],
    cursor: Number(cursor),
    has_more: false,
  };
  const maps = {
    documents: new Map<string, Row>(),
    grants: new Map<string, Row>(),
    user_state: new Map<string, Row>(),
    profiles: new Map<string, Row>(),
  };
  const removed = new Set<string>();
  for (;;) {
    const page = await pullAs(userId, merged.cursor, limit);
    if ('reset_required' in page) throw new Error('unexpected reset_required');
    for (const kind of ['documents', 'grants', 'user_state', 'profiles'] as const) {
      for (const row of page[kind]) maps[kind].set(keyOf(kind, row), row);
    }
    page.removed.forEach((id) => removed.add(id));
    merged.cursor = page.cursor;
    if (!page.has_more) break;
  }
  for (const kind of ['documents', 'grants', 'user_state', 'profiles'] as const) {
    merged[kind] = [...maps[kind].values()];
  }
  merged.removed = [...removed];
  return merged;
}
