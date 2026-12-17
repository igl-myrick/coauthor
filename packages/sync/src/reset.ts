// Resetting from the sync horizon (sync worker design, "Reset"; spec §6.5).

import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from './database';
import { removalTables, removeDocumentLocally } from './documents';
import { applyPage } from './pull';
import { assertUser, protectedRows } from './protection';
import { pushAll } from './push';
import { isRejectedCreate } from './records';
import type { SyncTransport } from './transport';

/**
 * Runs when the server says the cursor is below the sync horizon. Pushes first, so a failed
 * push (which throws) leaves the cursor as it was. Then pulls every page from cursor 0
 * without advancing the stored cursor, collecting the returned document IDs. Only after the
 * last page does one transaction drop each unreturned document, except protected ones and
 * rejected creates, and write the final cursor. A page that skipped a protected row ends
 * the reset with `'held'`, with nothing dropped and the cursor unchanged.
 */
export async function resetAll(
  db: LocalDatabase,
  transport: SyncTransport,
  userId: Uuid,
  limit: number,
): Promise<'done' | 'held'> {
  await pushAll(db, transport, userId);

  // "Returned": in some page's `documents` and not in a later page's `removed`.
  const returned = new Set<Uuid>();
  let cursor = 0;
  for (;;) {
    const response = await transport.pull(cursor, limit);
    if ('reset_required' in response)
      throw new Error('The server asked for a reset during a reset');
    const applied = await applyPage(db, userId, response, {
      advanceCursor: false,
      endsFullPull: !response.has_more,
    });
    if (applied.skipped) return 'held';
    for (const id of applied.documentIds) returned.add(id);
    for (const id of applied.removed) returned.delete(id);
    if (!response.has_more) {
      await finish(db, userId, returned, response.cursor);
      return 'done';
    }
    cursor = response.cursor;
  }
}

async function finish(
  db: LocalDatabase,
  userId: Uuid,
  returned: ReadonlySet<Uuid>,
  cursor: number,
): Promise<void> {
  await db.transaction('rw', removalTables(db), async () => {
    await assertUser(db, userId);
    const p = await protectedRows(db, userId);
    for (const doc of await db.documents.toArray()) {
      if (returned.has(doc.id) || p.documents.has(doc.id)) continue;
      // A rejected create, which the server never had, stays for "Retry" and "Discard".
      if (isRejectedCreate(doc)) continue;
      await removeDocumentLocally(db, doc.id, userId);
    }
    await db.syncMeta.put({ key: 'cursor', value: cursor });
  });
}
