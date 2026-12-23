import type { LocalDatabase } from '@coauthor/sync';

/** The native version of the next Dexie version after the app's own. */
export const nextVersion = (db: LocalDatabase) => (db.verno + 1) * 10;

/** Opens a database at a native version, as a newer app would (native is Dexie's times ten). */
export function openNative(name: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('open failed'));
    };
  });
}
