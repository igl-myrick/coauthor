// Repository functions for access grants (spec §6.2). No role checks: the server decides
// what the user may do, and the UI hides what their role doesn't permit.

import type { Uuid } from '@coauthor/shared';
import { currentUserId, grantEntityId, timestamp } from './context';
import type { LocalDatabase } from './database';
import { loadDocument, removalTables, removeDocumentLocally } from './documents';
import { enqueue } from './outbox';

/** Leaves a document shared with the user, and clears it from this device at once. */
export function leaveDocument(db: LocalDatabase, id: Uuid): Promise<void> {
  return db.transaction('rw', removalTables(db), async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    await loadDocument(db, id);
    const ownGrant = await db.accessGrants.get(['document', id, 'user', userId]);
    await removeDocumentLocally(db, id, userId);
    await enqueue(
      db,
      {
        op: 'grant.leave',
        entityId: grantEntityId(id, userId),
        payload: { resourceId: id },
        baseVersion: ownGrant?.version ?? null,
      },
      now,
    );
  });
}
