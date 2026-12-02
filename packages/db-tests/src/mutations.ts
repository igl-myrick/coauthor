import { asUser, newId } from './harness';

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
        select public.apply_mutations(${tx.json(wire)}) as results`,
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
