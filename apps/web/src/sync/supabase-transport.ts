// The sync worker's door to the server in the app: the two RPCs over supabase-js (sync
// worker design, "Approach"). Tests in `packages/db-tests` use their own transport.

import type { PullResponse, PushBatch, PushResults } from '@coauthor/shared';
import { SyncAuthError, type SyncTransport } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { askSession } from '../share-link/ask-session';
import { isAuthRefusal } from '../supabase-errors';

export function createSupabaseTransport(supabase: SupabaseClient): SyncTransport {
  async function call<T>(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    // Without a session the request would go as the anonymous role; don't send it.
    const session = await askSession(supabase);
    if (session === 'none') throw new SyncAuthError();
    // The session may well be fine: a failed sync, not a refused one, so syncing goes on.
    if (session === 'unreachable') throw new Error("Can't reach the server");

    const request = supabase.rpc(name, args);
    const response = await (signal === undefined ? request : request.abortSignal(signal));
    const { error, status } = response;
    if (error !== null) {
      if (isAuthRefusal(error, status)) throw new SyncAuthError(error.message);
      throw new Error(error.message);
    }
    // The client has no generated database types, so the RPC's result is untyped here; its
    // shape is the server's (`packages/shared` wire types).
    const data: unknown = response.data;
    return data as T;
  }

  return {
    push: (batch: PushBatch, signal?: AbortSignal) =>
      call<PushResults>('apply_mutations', { p_batch: batch }, signal),
    pull: (cursor: number, limit: number, signal?: AbortSignal) =>
      call<PullResponse>('pull_changes', { p_cursor: cursor, p_limit: limit }, signal),
  };
}
