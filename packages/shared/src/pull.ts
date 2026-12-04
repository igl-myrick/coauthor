// The envelope of `pull_changes` (spec §6.4), snake_case per spec §6.3.

import type { AccessGrantRow, DocumentRow, DocumentUserStateRow, ProfileRow, Uuid } from './rows';

/** One page of changes after a cursor. */
export type PullPage = {
  documents: DocumentRow[];
  grants: AccessGrantRow[];
  user_state: DocumentUserStateRow[];
  profiles: ProfileRow[];
  /** Document IDs to drop locally, with their content (lost access or purged). */
  removed: Uuid[];
  /** The cursor for the next pull. */
  cursor: number;
  has_more: boolean;
};

/** The cursor is below the sync horizon: pull again from 0 (spec §6.5). */
export type PullReset = { reset_required: true };

/** What `pull_changes` returns. */
export type PullResponse = PullPage | PullReset;
