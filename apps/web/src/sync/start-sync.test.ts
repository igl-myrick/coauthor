import 'fake-indexeddb/auto';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { testDatabase } from '../test/render-app';
import { startSync } from './start-sync';

let db: LocalDatabase;

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

/** A lock manager that grants every request at once. */
const locks: Pick<LockManager, 'request'> = {
  // The overloads differ only in whether options come before the callback, which is last.
  request: (name: string, ...rest: unknown[]) => {
    const callback = rest.at(-1) as LockGrantedCallback<unknown>;
    return Promise.resolve(callback({ name, mode: 'exclusive' }));
  },
};

function fakeClient() {
  const rpc = vi.fn((name: string) =>
    Promise.resolve(
      name === 'apply_mutations'
        ? { data: [], error: null }
        : { data: { kind: 'page', cursor: 0, rows: [], more: false }, error: null },
    ),
  );
  let session: object | null = { access_token: 't' };
  const setSession = (next: object | null) => {
    session = next;
  };
  const getSession = vi.fn(() => Promise.resolve({ data: { session }, error: null }));
  let listener: ((event: string) => void) | undefined;
  const onAuthStateChange = vi.fn((callback: (event: string) => void) => {
    listener = callback;
    return { data: { subscription: { unsubscribe: vi.fn() } } };
  });
  const emit = (event: string) => {
    listener?.(event);
  };
  // Only `rpc`, `auth.getSession` and `auth.onAuthStateChange` are used.
  const client = { rpc, auth: { getSession, onAuthStateChange } } as unknown as SupabaseClient;
  return { client, rpc, emit, setSession };
}

test('without Web Locks syncing is off', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

  expect(startSync(db, fakeClient().client, { locks: undefined })).toBeNull();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(
    'Syncing is off: Web Locks need a secure context (HTTPS or localhost).',
  );
});

test('with Web Locks the worker starts and runs', async () => {
  // The results don't match the batch, so nothing is applied; the push is what's checked.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await bindUser(db, uuidv7());
  await createDocument(db, { title: 'Plan' });
  const { client, rpc } = fakeClient();

  const worker = startSync(db, client, { locks });
  expect(worker).not.toBeNull();
  await worker?.syncNow();
  await worker?.stop();

  expect(rpc.mock.calls.map(([name]) => name)).toContain('apply_mutations');
});

test('a token refresh runs the worker again, ending a pause', async () => {
  await bindUser(db, uuidv7());
  const { client, rpc, emit, setSession } = fakeClient();
  setSession(null);
  const worker = startSync(db, client, { locks });
  // No session: the run stops with SyncAuthError, and the worker pauses.
  await worker?.syncNow();
  expect(worker?.lastError?.name).toBe('SyncAuthError');
  expect(rpc).not.toHaveBeenCalled();

  setSession({ access_token: 'new' });
  emit('TOKEN_REFRESHED');

  await vi.waitFor(() => {
    expect(rpc).toHaveBeenCalledWith('pull_changes', { p_cursor: 0, p_limit: 500 });
  });
  await worker?.stop();
});
