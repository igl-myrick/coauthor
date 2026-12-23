import type { LocalDatabase, SyncWorker } from '@coauthor/sync';
import type { ContentManager } from '../content/content-manager';

/**
 * Stops everything that uses the local database once a newer version of the app has upgraded it
 * (old tabs design); `App` asks for a reload. Stopping the worker also releases the sync lock,
 * so an updated tab can sync while this one stays open.
 */
export function stopOnUpgrade(
  db: LocalDatabase,
  {
    syncWorker,
    contentAuth,
  }: {
    syncWorker: Pick<SyncWorker, 'stop'> | null;
    contentAuth: { stop(): void; readonly content: Pick<ContentManager, 'closeAll'> };
  },
): void {
  db.onUpgradedElsewhere(() => {
    void syncWorker?.stop();
    // First, so a refreshed token can't resume the documents.
    contentAuth.stop();
    contentAuth.content.closeAll();
  });
}
