// Listens for `access_changed` (spec §7.2): the triggers on `access_grants` and `documents`
// send the document's ID. Notifications sent while the listener isn't listening are lost, so
// every time it starts listening (the first time included) it asks for a re-check of every
// open connection.
import postgres from 'postgres';
import { parseDocumentName } from '@coauthor/shared';

const CHANNEL = 'access_changed';

/** How long to wait before trying LISTEN again when it couldn't start. */
export const LISTEN_RETRY_MS = 5000;

export type AccessListener = { stop(): Promise<void> };

/**
 * Starts listening without waiting for it: a database that is down at startup mustn't stop
 * the server, which refuses connections as `unavailable` meanwhile. postgres.js re-listens by
 * itself after a dropped connection; a LISTEN that fails to start is retried here.
 */
export function startAccessListener(opts: {
  databaseUrl: string;
  onChange: (documentId: string) => void;
  onListen: () => void;
  retryMs?: number;
}): AccessListener {
  // A client of its own, so the listener starts and ends with the server, apart from the
  // hooks' pool (postgres.js would give LISTEN a dedicated connection either way).
  const sql = postgres(opts.databaseUrl, { max: 1, onnotice: () => {} });
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function attempt(): void {
    sql
      .listen(
        CHANNEL,
        (payload) => {
          // The payload is a document ID; anything else is ignored.
          const parsed = parseDocumentName(`doc:${payload}`);
          if (parsed) opts.onChange(parsed.documentId);
        },
        () => {
          if (!stopped) opts.onListen();
        },
      )
      .catch((error: unknown) => {
        if (stopped) return;
        console.error('collab: LISTEN access_changed failed; retrying', { error });
        timer = setTimeout(attempt, opts.retryMs ?? LISTEN_RETRY_MS);
      });
  }
  attempt();

  return {
    async stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      await sql.end({ timeout: 1 });
    },
  };
}
