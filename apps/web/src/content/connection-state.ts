import type { FinalRefusalReason } from '@coauthor/shared';

/**
 * Set while disconnected when the server's last answer was read-only: it stands until the server
 * answers again, so losing the connection never undoes a downgrade (access changes design).
 */
type LastAnswer = { wasReadOnly?: true };

/** Where one document's live connection stands (editor live design, "Connection state"). */
export type ConnectionState =
  /** Loaded, but the server doesn't have the document yet (its row has no `changeSeq`). */
  | { kind: 'waiting' }
  /** No session, or the server refused the token; resumes on a refresh or sign-in. */
  | ({ kind: 'paused' } & LastAnswer)
  | ({ kind: 'connecting' } & LastAnswer)
  /** The socket is down; it reconnects by itself. */
  | ({ kind: 'offline' } & LastAnswer)
  /** The server couldn't check access; retrying on a delay. */
  | ({ kind: 'unavailable' } & LastAnswer)
  /**
   * `synced` is false after each connect until the server has answered with all of the doc or, on a
   * read-only connection, answered at all; then it holds until the connection drops. Edits made
   * since are in `unsyncedChanges`, so everything is on the server only with both.
   */
  | { kind: 'connected'; readOnly: boolean; synced: boolean; unsyncedChanges: number }
  /** A final answer for this document; not retried while it stays open. */
  | { kind: 'refused'; reason: FinalRefusalReason };
