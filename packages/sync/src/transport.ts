// The worker's only door to the server: the two RPCs (spec §6.3, §6.4), behind an interface
// so the app wires in Supabase and tests wire in a fake.

import type { PullResponse, PushBatch, PushResults } from '@coauthor/shared';

export type SyncTransport = {
  /** `apply_mutations`. */
  push(batch: PushBatch): Promise<PushResults>;
  /** `pull_changes`. */
  pull(cursor: number, limit: number): Promise<PullResponse>;
};

/** The server refused the session (expired or invalid token). Syncing pauses; editing does not. */
export class SyncAuthError extends Error {
  constructor(message = 'The sync session is not authorized') {
    super(message);
    this.name = 'SyncAuthError';
  }
}
