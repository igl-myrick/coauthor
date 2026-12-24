// Local persistence of document content (ADR 0005). Content lives in the metadata database,
// in a table `y-dexie` manages, so clearing it can join the transaction that removes the
// document's metadata. This is the only module that imports `y-dexie`; it imports nothing else
// from this package, so `@coauthor/sync` can use it without loading the Tiptap schema.

import type { DocumentKind } from '@coauthor/shared';
import { Dexie, type Table } from 'dexie';
import yDexie, { DexieYProvider } from 'y-dexie';
import * as Y from 'yjs';

/** The content table, for the database's `version(n).stores()`. */
export const CONTENT_STORES = { contents: 'key, doc: Y.Doc' };

/** The upload records table, for a database version after the one with CONTENT_STORES. */
export const CONTENT_UPLOAD_STORES = { contentUploads: 'key' };

/** `y-dexie`'s addon, for the database's `addons`. */
export const contentAddon = yDexie;

// `y-dexie` keeps each row's updates in a table named after the table and its Y.Doc property.
const UPDATES_TABLE = '$contents.doc_updates';

/** `doc` is only ever given on `add` (`saveContent`); `y-dexie` stores it as an update, not in the row. */
export type ContentRow = { key: string; doc?: Y.Doc };

/**
 * `through` is the number of the last update row under `key` that the server is known to have.
 * No record means none. `y-dexie` numbers rows upward and never reuses a number, and its
 * compression writes the merged row at the highest number it merged, so a row the server lacks
 * stays above `through`.
 */
export type ContentUploadRow = { key: string; through: number };

export type ContentDatabase = Dexie & {
  contents: Table<ContentRow, string>;
  contentUploads: Table<ContentUploadRow, string>;
};

/** The tables a transaction must include for `clearPersistence` to join it. */
export function contentTables(db: ContentDatabase): Table[] {
  return [db.contents, db.table(UPDATES_TABLE), db.contentUploads];
}

export type PersistenceHandle = {
  /** Resolves once the stored content is in the doc; rejects if that can no longer happen. */
  whenSynced: Promise<void>;
  /** Stops saving the doc. Stored content stays. Idempotent. */
  detach(): Promise<void>;
  /**
   * Whether saving an edit on this device has failed since the content loaded (storage full,
   * database closed). Sticky while attached: the failed edit stays in the doc, never
   * discarded, but isn't stored on the device. A failed load rejects `whenSynced` instead.
   */
  readonly saveFailed: boolean;
  /** Calls `listener` with each failed save after the content loaded. Returns an unsubscribe. */
  onSaveError(listener: (error: unknown) => void): () => void;
};

/**
 * A row of `y-dexie`'s updates table: `i` numbers it, `k` is its key, `u` is a V2 update.
 * `received` is ours: the change came from the server, so it isn't waiting. `y-dexie` drops it when
 * it merges rows, and the merged row then counts as waiting until the server is asked.
 */
type UpdateRow = { i: number; k: string; u: Uint8Array; received?: 1 };

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const DOCUMENT_ID = new RegExp(`^${UUID}$`);
const KEY = new RegExp(`^${UUID}(:comments)?$`);

/** The key a document's content (`{id}`) or comments (`{id}:comments`) are saved under. */
export function contentKey(documentId: string, kind: DocumentKind): string {
  return kind === 'content' ? documentId : `${documentId}:comments`;
}

// Marks the bridge's own applications, so neither side sends them back.
const BRIDGE = Symbol('persistence bridge');
// The same, for a change the caller's doc got from the server.
const RECEIVED = Symbol('persistence bridge, received');

/** Updates of `y-dexie`'s docs that came from the server, by the array it saves. */
const receivedUpdates = new WeakSet<Uint8Array>();
const markReceived = (update: Uint8Array, origin: unknown) => {
  if (origin === RECEIVED) receivedUpdates.add(update);
};

const marksRows = new WeakSet<ContentDatabase>();
/** Has `db` mark the rows of received updates, in the same write that saves them. */
function markRows(db: ContentDatabase): void {
  if (marksRows.has(db)) return;
  marksRows.add(db);
  db.table<UpdateRow, number>(UPDATES_TABLE).hook('creating', (_key, row) => {
    if (receivedUpdates.has(row.u)) row.received = 1;
  });
}

/**
 * Saves `doc` under `key` (from `contentKey`) and loads what is stored there into it.
 * `y-dexie` owns the doc it persists, so the caller's doc is bridged to it rather than
 * replaced: `y-dexie` destroying its doc never touches the caller's. The handle detaches by
 * itself when the stored row is deleted (here, in another tab or by a committed transaction)
 * and when the caller's doc is destroyed.
 *
 * `isFromServer` says whether an update with this origin came from the server, which therefore has
 * it. Such changes never count as waiting (`waitingContent`).
 */
export function attachPersistence(
  db: ContentDatabase,
  doc: Y.Doc,
  key: string,
  { isFromServer = () => false }: { isFromServer?: (origin: unknown) => boolean } = {},
): PersistenceHandle {
  if (!KEY.test(key)) throw new Error(`Not a content key: ${JSON.stringify(key)}`);
  markRows(db);

  let detached = false;
  let loaded = false;
  let saveFailed = false;
  const saveErrorListeners = new Set<(error: unknown) => void>();
  let stored: Y.Doc | undefined;
  let stopSaveErrors: (() => void) | undefined;
  let settle: { resolve(): void; reject(error: unknown): void } | undefined;
  const whenSynced = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // A caller that never awaits `whenSynced` must not see an unhandled rejection.
  whenSynced.catch(() => undefined);

  const toStored = (update: Uint8Array, origin: unknown) => {
    if (origin === BRIDGE || !stored || stored.isDestroyed) return;
    Y.applyUpdate(stored, update, isFromServer(origin) ? RECEIVED : BRIDGE);
  };
  const toCaller = (update: Uint8Array, origin: unknown) => {
    if (origin !== BRIDGE && origin !== RECEIVED) Y.applyUpdate(doc, update, BRIDGE);
  };

  const detach = (reason: unknown = new Error('Persistence was detached before it loaded')) => {
    if (detached) return Promise.resolve();
    detached = true;
    settle?.reject(reason);
    saveErrorListeners.clear();
    stopSaveErrors?.();
    doc.off('update', toStored);
    doc.off('destroy', onCallerDestroy);
    if (stored) {
      stored.off('update', toCaller);
      stored.off('destroy', onStoredDestroy);
      DexieYProvider.release(stored);
    }
    return Promise.resolve();
  };
  const onCallerDestroy = () => void detach();
  // While we hold a reference, `y-dexie` destroys its doc only when the row is gone. Until it
  // noticed, edits here (or in another tab) were still written as update rows for the deleted
  // row; every such write was queued before this point, so this runs after them.
  const onStoredDestroy = () => {
    void detach();
    void removeOrphanedUpdates(db, key).catch(() => undefined);
  };
  doc.on('destroy', onCallerDestroy);

  const load = async () => {
    // `y-dexie` destroys a doc whose row is missing, so the row comes first. One transaction,
    // so two attaches for the same key can't both add it.
    await db.transaction('rw', contentTables(db), async () => {
      if (!(await db.contents.get(key))) await db.contents.add({ key });
    });
    if (detached) return;

    const current = DexieYProvider.getOrCreateDocument(db, 'contents', 'doc', key);
    // Before the load: `y-dexie` saves an update from its own listener, which must come second.
    // Never removed: every attach of this key shares the doc, and so this one listener.
    current.on('updateV2', markReceived);
    const provider = DexieYProvider.load(current);
    // `y-dexie` reports a failed write of an update here. Before the load, the same errors
    // reject `whenLoaded`, and the handle detaches.
    const onProviderError = (error: unknown) => {
      if (!loaded || detached) return;
      saveFailed = true;
      for (const listener of [...saveErrorListeners]) listener(error);
    };
    provider.on('error', onProviderError);
    // The provider is shared by every attach of this key, so this one's listener goes with it.
    stopSaveErrors = () => {
      provider.off('error', onProviderError);
    };
    stored = current;
    current.on('destroy', onStoredDestroy);
    await provider.whenLoaded;
    if (detached) return;

    Y.applyUpdate(doc, Y.encodeStateAsUpdate(current), BRIDGE);
    Y.applyUpdate(current, Y.encodeStateAsUpdate(doc), BRIDGE);
    current.on('update', toCaller);
    doc.on('update', toStored);
    loaded = true;
    settle?.resolve();
  };
  load().catch((error: unknown) => void detach(error));

  return {
    whenSynced,
    detach: () => detach(),
    get saveFailed() {
      return saveFailed;
    },
    onSaveError(listener) {
      if (detached) return () => undefined;
      saveErrorListeners.add(listener);
      return () => {
        saveErrorListeners.delete(listener);
      };
    },
  };
}

/**
 * Stores `doc` as the content under `key`, for content no doc has open yet (a new copy). The
 * row and the doc's state go in as one write: `y-dexie` turns a `Y.Doc` given on `add` into an
 * update in the same transaction. Inside a transaction that includes `contentTables(db)` it
 * joins that transaction and rolls back with it. Rejects if `key` already holds content.
 */
export async function saveContent(db: ContentDatabase, key: string, doc: Y.Doc): Promise<void> {
  if (!KEY.test(key)) throw new Error(`Not a content key: ${JSON.stringify(key)}`);
  await db.contents.add({ key, doc });
}

/** Deletes the update rows left for `key`, unless its row exists again (it was re-attached). */
function removeOrphanedUpdates(db: ContentDatabase, key: string): Promise<void> {
  return db.transaction('rw', contentTables(db), async () => {
    if (await db.contents.get(key)) return;
    await db.table(UPDATES_TABLE).where('k').equals(key).delete();
  });
}

/**
 * Joins the surrounding transaction, or makes one. Inside a transaction, Dexie itself rejects
 * a table that transaction doesn't include.
 */
async function inContentTransaction(db: ContentDatabase, work: () => Promise<void>): Promise<void> {
  await (Dexie.currentTransaction ? work() : db.transaction('rw', contentTables(db), work));
}

/**
 * Deletes a document's content and comments, with their stored updates and upload records.
 * Inside a transaction that includes `contentTables(db)` it joins that transaction and rolls
 * back with it.
 */
export async function clearPersistence(db: ContentDatabase, documentId: string): Promise<void> {
  if (!DOCUMENT_ID.test(documentId)) {
    throw new Error(`Not a document ID: ${JSON.stringify(documentId)}`);
  }
  const keys = [contentKey(documentId, 'content'), contentKey(documentId, 'comments')];
  await inContentTransaction(db, async () => {
    await db.contents.bulkDelete(keys);
    await db.contentUploads.bulkDelete(keys);
  });
}

/** Deletes every document's content and comments (sign-out). Joins a surrounding transaction. */
export async function clearAllPersistence(db: ContentDatabase): Promise<void> {
  await inContentTransaction(db, async () => {
    await db.contents.clear();
    await db.contentUploads.clear();
  });
}

/** `last` is the number of the key's last row that didn't come from the server. */
export type WaitingContent = { documentId: string; kind: 'content' | 'comments'; last: number };

/** What `key`'s record says, and the update rows saved since, in order. */
async function rowsAfterRecord(
  db: ContentDatabase,
  key: string,
): Promise<{ recorded: number; rows: UpdateRow[] }> {
  const recorded = (await db.contentUploads.get(key))?.through ?? 0;
  const updates = db.table<UpdateRow, number>(UPDATES_TABLE);
  const ofKey = updates.where('k').equals(key);
  const [last = 0] = await ofKey.clone().reverse().limit(1).primaryKeys();
  // Nearly every document: the one number was enough.
  if (last <= recorded) return { recorded, rows: [] };
  const numbers = await ofKey.primaryKeys();
  const rows = await updates.bulkGet(numbers.filter((i) => i > recorded));
  return { recorded, rows: rows.filter((row) => row !== undefined) };
}

/**
 * The keys that may have rows after their record, in order: every one that has, and a few that
 * don't. Three requests, however many documents there are, as one or two for each key took WebKit
 * seconds (sign-out design, "What is at risk").
 *
 * The index lists the row numbers by key, but not the keys. A number that is some record's
 * `through` is that key's row, since `y-dexie` never reuses a number, and shows how far the list
 * has got. Any other row may be one the server lacks, and belongs to a key from the last one known
 * to the next.
 */
async function keysToCheck(db: ContentDatabase): Promise<string[]> {
  const keys = await db.contents.toCollection().primaryKeys();
  const recordOf = new Map(
    (await db.contentUploads.toArray()).map(({ key, through }) => [through, key]),
  );
  const numbers = await db.table<UpdateRow, number>(UPDATES_TABLE).orderBy('k').primaryKeys();

  const check: string[] = [];
  /** Where the last known key is in `keys`. */
  let at = 0;
  let unknownRows = false;
  /** Goes on to `key`, adding every key up to it if there were unknown rows on the way. */
  const goTo = (key: string) => {
    for (let next = keys[at]; next !== undefined && next <= key; next = keys[at]) {
      if (unknownRows && check.at(-1) !== next) check.push(next);
      // Rows after its record may follow.
      if (next === key) break;
      at += 1;
    }
    unknownRows = false;
  };
  for (const number of numbers) {
    const key = recordOf.get(number);
    if (key === undefined) unknownRows = true;
    else goTo(key);
  }
  if (unknownRows) check.push(...keys.slice(at).filter((key) => key !== check.at(-1)));
  return check;
}

/**
 * The content and comments with saved changes the server isn't known to have; changes received from
 * it don't count. Reads whole rows only where some were saved since the record.
 */
export function waitingContent(db: ContentDatabase): Promise<WaitingContent[]> {
  return db.transaction('r', contentTables(db), async () => {
    const waiting: WaitingContent[] = [];
    for (const key of await keysToCheck(db)) {
      const last = (await rowsAfterRecord(db, key)).rows.findLast((row) => !row.received)?.i;
      if (last === undefined) continue;
      const [documentId = key, comments] = key.split(':');
      waiting.push({ documentId, kind: comments ? 'comments' : 'content', last });
    }
    return waiting;
  });
}

/**
 * Records what the server has of `key`, given `onServer`, a snapshot of the server's doc. The
 * record moves up past every saved row that the snapshot contains or that came from the server,
 * stopping at the first other one, so an edit saved by another tab or after the snapshot stays
 * waiting. It never moves back, and nothing is written once the content is cleared.
 */
export function markUploaded(
  db: ContentDatabase,
  key: string,
  onServer: Y.Snapshot,
): Promise<void> {
  return moveRecord(
    db,
    key,
    // Rows are in Yjs's V2 format; the containment check is exported for V1 only.
    (row) => Y.snapshotContainsUpdate(onServer, Y.convertUpdateFormatV2ToV1(row.u)),
  ).then(() => undefined);
}

/**
 * Moves `key`'s record up past the changes received from the server, without asking it anything.
 * Resolves whether something after them is still waiting.
 */
export function settleReceived(db: ContentDatabase, key: string): Promise<boolean> {
  return moveRecord(db, key, () => false);
}

/**
 * Moves `key`'s record up past the rows the server has: received ones, and those `onServer` says
 * so of. Stops at the first other one, and resolves whether there is one.
 */
function moveRecord(
  db: ContentDatabase,
  key: string,
  onServer: (row: UpdateRow) => boolean,
): Promise<boolean> {
  return db.transaction('rw', contentTables(db), async () => {
    if (!(await db.contents.get(key))) return false;
    const { recorded, rows } = await rowsAfterRecord(db, key);
    const firstLeft = rows.findIndex((row) => !row.received && !onServer(row));
    const through = (firstLeft === -1 ? rows : rows.slice(0, firstLeft)).at(-1)?.i ?? recorded;
    if (through > recorded) await db.contentUploads.put({ key, through });
    return firstLeft !== -1;
  });
}
