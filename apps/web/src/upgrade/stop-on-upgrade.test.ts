import 'fake-indexeddb/auto';
import { signedInUserId, type LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { nextVersion, openNative } from '../test/open-native';
import { testDatabase } from '../test/render-app';
import { stopOnUpgrade } from './stop-on-upgrade';

let db: LocalDatabase;
let newer: IDBDatabase | undefined;

beforeEach(async () => {
  db = testDatabase();
  newer = undefined;
  // Opens it.
  await signedInUserId(db);
});

afterEach(async () => {
  newer?.close();
  await db.delete();
});

function parts() {
  return {
    syncWorker: { stop: vi.fn(() => Promise.resolve()) },
    backgroundUpload: { stop: vi.fn(() => Promise.resolve()) },
    contentAuth: { stop: vi.fn<() => void>(), content: { closeAll: vi.fn<() => void>() } },
    syncStatus: { stop: vi.fn<() => void>() },
  };
}

test('an upgrade stops syncing and uploading, and closes every document', async () => {
  const { syncWorker, backgroundUpload, contentAuth, syncStatus } = parts();
  stopOnUpgrade(db, { syncWorker, backgroundUpload, contentAuth, syncStatus });
  const stops = [
    syncStatus.stop,
    syncWorker.stop,
    backgroundUpload.stop,
    contentAuth.stop,
    contentAuth.content.closeAll,
  ];
  for (const stop of stops) expect(stop).not.toHaveBeenCalled();

  newer = await openNative(db.name, nextVersion(db));

  for (const stop of stops) expect(stop).toHaveBeenCalledTimes(1);
  // Stopped first, or it could start an upload as the documents close.
  expect(backgroundUpload.stop).toHaveBeenCalledBefore(contentAuth.content.closeAll);
});

test('it works without a sync worker or background upload', async () => {
  const { contentAuth, syncStatus } = parts();
  stopOnUpgrade(db, { syncWorker: null, backgroundUpload: null, contentAuth, syncStatus });

  newer = await openNative(db.name, nextVersion(db));

  expect(contentAuth.content.closeAll).toHaveBeenCalledTimes(1);
});
