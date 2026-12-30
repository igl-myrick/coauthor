import { SyncAuthError } from '@coauthor/sync';
import type { PushBatch } from '@coauthor/shared';
import { AuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import { expect, test, vi } from 'vitest';
import { createSupabaseTransport } from './supabase-transport';

// As supabase-js returns it: the HTTP status is on the result, not on the error.
type RpcResult = {
  data: unknown;
  error: { code: string; message: string } | null;
  status?: number;
};

/** The two parts of the Supabase client the transport uses. */
function fakeClient(
  result: RpcResult,
  session: object | null = { access_token: 't' },
  sessionError: Error | null = null,
) {
  // As supabase-js's builder: awaited for the result, after taking a signal.
  const abortSignal = vi.fn<(signal: AbortSignal) => Promise<RpcResult>>();
  const rpc = vi.fn(() => {
    const request = Object.assign(Promise.resolve(result), { abortSignal });
    abortSignal.mockReturnValue(request);
    return request;
  });
  const getSession = vi.fn(() => Promise.resolve({ data: { session }, error: sessionError }));
  // Only `rpc` and `auth.getSession` are used; the rest of the client isn't needed here.
  const client = { rpc, auth: { getSession } } as unknown as SupabaseClient;
  return { client, rpc, abortSignal };
}

const batch = [] as PushBatch;

test('push sends the batch to apply_mutations', async () => {
  const { client, rpc } = fakeClient({ data: [{ status: 'applied' }], error: null });

  const results = await createSupabaseTransport(client).push(batch);

  expect(rpc).toHaveBeenCalledWith('apply_mutations', { p_batch: batch });
  expect(results).toEqual([{ status: 'applied' }]);
});

test('pull sends the cursor and limit to pull_changes', async () => {
  const page = { kind: 'page', cursor: 7, rows: [] };
  const { client, rpc } = fakeClient({ data: page, error: null });

  const result = await createSupabaseTransport(client).pull(3, 500);

  expect(rpc).toHaveBeenCalledWith('pull_changes', { p_cursor: 3, p_limit: 500 });
  expect(result).toEqual(page);
});

test('no session is SyncAuthError without a request', async () => {
  const { client, rpc } = fakeClient({ data: null, error: null }, null);

  await expect(createSupabaseTransport(client).pull(0, 500)).rejects.toBeInstanceOf(SyncAuthError);
  expect(rpc).not.toHaveBeenCalled();
});

test('an expired token is SyncAuthError', async () => {
  const { client } = fakeClient({
    data: null,
    error: { code: 'PGRST303', message: 'JWT expired' },
    status: 401,
  });

  await expect(createSupabaseTransport(client).push(batch)).rejects.toBeInstanceOf(SyncAuthError);
});

test('other errors are plain errors', async () => {
  const { client } = fakeClient({
    data: null,
    error: { code: 'XX000', message: 'boom' },
    status: 500,
  });

  const error: unknown = await createSupabaseTransport(client)
    .push(batch)
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(SyncAuthError);
  expect((error as Error).message).toBe('boom');
});

test('the signal reaches the request', async () => {
  const { client, abortSignal } = fakeClient({ data: [], error: null });
  const transport = createSupabaseTransport(client);
  const push = new AbortController();
  const pull = new AbortController();

  await transport.push(batch, push.signal);
  await transport.pull(0, 500, pull.signal);

  expect(abortSignal.mock.calls).toEqual([[push.signal], [pull.signal]]);
});

test('an unreachable server is a plain error, not SyncAuthError', async () => {
  const { client, rpc } = fakeClient(
    { data: null, error: null },
    null,
    new AuthRetryableFetchError('Failed to fetch', 0),
  );

  const error: unknown = await createSupabaseTransport(client)
    .pull(0, 500)
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(SyncAuthError);
  expect(rpc).not.toHaveBeenCalled();
});
