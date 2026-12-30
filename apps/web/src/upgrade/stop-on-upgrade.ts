import type { LocalDatabase, SyncWorker } from '@coauthor/sync';
import type { BackgroundUpload } from '../content/background-upload';
import type { ContentManager } from '../content/content-manager';

/**
 * Stops everything that uses the local database once a newer version of the app has upgraded it
 * (old tabs design); `App` asks for a reload. Stopping the worker also releases the sync lock,
 * so an updated tab can sync while this one stays open; stopping the background upload does the
 * same for uploads.
 */
export function stopOnUpgrade(
  db: LocalDatabase,
  {
    syncWorker,
    backgroundUpload,
    contentAuth,
    syncStatus,
  }: {
    syncWorker: Pick<SyncWorker, 'stop'> | null;
    backgroundUpload: Pick<BackgroundUpload, 'stop'> | null;
    contentAuth: { stop(): void; readonly content: Pick<ContentManager, 'closeAll'> };
    syncStatus: { stop(): void };
  },
): void {
  db.onUpgradedElsewhere(() => {
    // Before the rest, whose stopping it would tell of.
    syncStatus.stop();
    void syncWorker?.stop();
    // Before the documents close, so it starts no upload as their holds end.
    void backgroundUpload?.stop();
    // Before the documents close, so a refreshed token can't resume them.
    contentAuth.stop();
    contentAuth.content.closeAll();
  });
}
