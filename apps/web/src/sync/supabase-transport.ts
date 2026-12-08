// The sync worker's door to the server in the app: the two RPCs over supabase-js (sync
// worker design, "Approach"). Tests in `packages/db-tests` use their own transport.

import type { PullResponse, PushBatch, PushResults } from '@coauthor/shared';
import { SyncAuthError, type SyncTransport } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';

/** PostgREST's codes for a missing, invalid or expired JWT. */
const AUTH_CODES = new Set(['PGRST301', 'PGRST302', 'PGRST303']);

export function createSupabaseTransport(supabase: SupabaseClient): SyncTransport {
  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    // Without a session the request would go as the anonymous role; don't send it.
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData.session === null) throw new SyncAuthError();

    const response = await supabase.rpc(name, args);
    const { error, status } = response;
    if (error !== null) {
      if (status === 401 || AUTH_CODES.has(error.code)) throw new SyncAuthError(error.message);
      throw new Error(error.message);
    }
    // The client has no generated database types, so the RPC's result is untyped here; its
    // shape is the server's (`packages/shared` wire types).
    const data: unknown = response.data;
    return data as T;
  }

  return {
    push: (batch: PushBatch) => call<PushResults>('apply_mutations', { p_batch: batch }),
    pull: (cursor: number, limit: number) =>
      call<PullResponse>('pull_changes', { p_cursor: cursor, p_limit: limit }),
  };
}
