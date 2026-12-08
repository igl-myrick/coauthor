// The RPCs as PostgREST runs them. PostgREST connects as `authenticator`, whose sessions
// preload `safeupdate`: an UPDATE or DELETE without a WHERE clause fails there, though it
// passes on the `postgres` connection the other tests use.

import type { PullResponse, PushResults } from '@coauthor/shared';
import postgres from 'postgres';
import { afterAll, expect, test } from 'vitest';
import { createUser, newId } from './harness';
import { mutation } from './mutations';

const DB_URL =
  process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const url = new URL(DB_URL);
url.username = 'authenticator';
const api = postgres(url.toString(), { onnotice: () => {} });

afterAll(async () => {
  await api.end();
});

/** Runs `fn` as PostgREST does for a request signed in as `userId`. */
async function viaApi<T>(userId: string, fn: (tx: postgres.TransactionSql) => Promise<T>) {
  let result!: T;
  await api.begin(async (tx) => {
    await tx`set local role authenticated`;
    await tx`select set_config('request.jwt.claims', json_build_object('sub', ${userId}::text, 'role', 'authenticated')::text, true)`;
    result = await fn(tx);
  });
  return result;
}

test('the API connection rejects an UPDATE without a WHERE clause', async () => {
  // Guards this file's premise: if safeupdate stops loading here, the tests below prove nothing.
  await expect(
    api.begin(async (tx) => {
      await tx`create temporary table t (x int)`;
      await tx`update t set x = 1`;
    }),
  ).rejects.toThrow(/WHERE clause/);
});

test('apply_mutations applies a document.create through the API', async () => {
  const userId = await createUser();
  const entry = await mutation('document.create', {
    id: await newId(),
    title: '',
    allowCopies: true,
    ownerGrantId: await newId(),
  });

  const [row] = await viaApi(
    userId,
    (tx) =>
      tx<{ results: PushResults }[]>`
        select public.apply_mutations(${JSON.stringify([entry])}::text::jsonb) as results`,
  );

  expect(row?.results).toEqual([expect.objectContaining({ status: 'applied' })]);
});

test('pull_changes works through the API', async () => {
  const userId = await createUser();

  const [row] = await viaApi(
    userId,
    (tx) => tx<{ page: PullResponse }[]>`select public.pull_changes(0, 500) as page`,
  );

  expect(row?.page).toHaveProperty('cursor');
});
