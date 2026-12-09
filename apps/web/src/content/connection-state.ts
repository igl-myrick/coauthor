/** Where one document's live connection stands (editor live design, "Connection state"). */
export type ConnectionState =
  /** Loaded, but the server doesn't have the document yet (its row has no `changeSeq`). */
  | { kind: 'waiting' }
  /** No session, or the server refused the token; resumes on a refresh or sign-in. */
  | { kind: 'paused' }
  | { kind: 'connecting' }
  /** The socket is down; it reconnects by itself. */
  | { kind: 'offline' }
  /** The server couldn't check access; retrying on a delay. */
  | { kind: 'unavailable' }
  | { kind: 'connected'; readOnly: boolean; synced: boolean; unsyncedChanges: number }
  /** A final answer for this document; not retried while it stays open. */
  | { kind: 'refused'; reason: RefusalReason };

export type RefusalReason = 'forbidden' | 'not_found' | 'trashed' | 'invalid_name';
