// Local persistence of document content (ADR 0005). Content lives in the metadata database,
// in a table `y-dexie` manages, so clearing it can join the transaction that removes the
// document's metadata. This is the only module that imports `y-dexie`; it imports nothing else
// from this package, so `@coauthor/sync` can use it without loading the Tiptap schema.

import type { DocumentKind } from '@coauthor/shared';
import { Dexie, liveQuery, type Table } from 'dexie';
import yDexie, { DexieYProvider } from 'y-dexie';
import * as Y from 'yjs';

/** The content table, for the database's `version(n).stores()`. */
export const CONTENT_STORES = { contents: 'key, doc: Y.Doc' };

/** The upload records table, for a database version after the one with CONTENT_STORES. */
export const CONTENT_UPLOAD_STORES = { contentUploads: 'key' };

/** `y-dexie`'s addon, with our hook on its rows, for the database's `addons`. */
export const contentAddon = (db: Dexie): void => {
  yDexie(db);
  // Every tab compresses, even one that never attaches a doc, so the hook can't wait for that.
  // Dexie runs this before any other request, each time the database opens.
  db.on('ready', () => hookRows(db), true);
};

// `y-dexie` keeps each row's updates in a table named after the table and its Y.Doc property.
const UPDATES_TABLE = '$contents.doc_updates';

/**
 * `doc` is only ever given on `add` (`saveContent`, `replaceContent`); `y-dexie` stores it as an
 * update, not in the row. `replacement` counts how often the content was replaced; absent means 0.
 */
export type ContentRow = { key: string; doc?: Y.Doc; replacement?: number };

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
  /** Which replacement of the content it loaded (`contentStamp`); 0 before it loads. */
  readonly replacement: number;
  /**
   * Calls `listener` when the stored content is replaced (`replaceContent`, here or in another
   * tab). The handle has detached by then, and the doc still holds the old content: open a new
   * doc for the new one. Returns an unsubscribe.
   */
  onReplaced(listener: () => void): () => void;
};

/**
 * A row of `y-dexie`'s updates table: `i` numbers it, `k` is its key, `u` is a V2 update.
 * `received` is ours: the change came from the server, so it isn't waiting. `y-dexie` drops it when
 * it merges rows, and the merged row then counts as waiting until the server is asked.
 * `r` is ours too: the replacement of the content that the doc which made the change had loaded.
 * Merged rows and those of a doc given on `add` don't have it.
 */
type UpdateRow = { i: number; k: string; u: Uint8Array; received?: 1; r?: number };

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
/** The replacement each of `y-dexie`'s docs was loaded for. */
const replacementOf = new WeakMap<Y.Doc, number>();
/** The same for each update of those docs, by the array it saves. */
const updateReplacements = new WeakMap<Uint8Array, number>();
const markUpdate = (update: Uint8Array, origin: unknown, stored: Y.Doc) => {
  if (origin === RECEIVED) receivedUpdates.add(update);
  const replacement = replacementOf.get(stored);
  if (replacement !== undefined) updateReplacements.set(update, replacement);
};

/** `y-dexie`'s docs that were destroyed because their content was replaced, not deleted. */
const replacedDocs = new WeakSet<Y.Doc>();
/**
 * Destroys `y-dexie`'s doc, which stops it saving and drops it from `y-dexie`'s cache. Every
 * handle attached to it hears of that, and so tells its owner.
 */
function destroyReplaced(stored: Y.Doc): void {
  replacedDocs.add(stored);
  stored.destroy();
}

const hookedRows = new WeakSet<Dexie>();
/**
 * Has `db` mark the rows of updates (`UpdateRow`), in the same write that saves them, and refuse
 * a merged row that a compression made from old rows.
 */
function hookRows(db: Dexie): void {
  if (hookedRows.has(db)) return;
  hookedRows.add(db);
  db.table<UpdateRow, number>(UPDATES_TABLE).hook('creating', (key: number | undefined, row) => {
    // `y-dexie` compresses by reading rows in one transaction and merging them in a later one. If
    // the content was replaced or cleared in between, that would bring the old text back. New rows
    // get their number from the database, and a merged row goes over the last one it merges, so a
    // number given for a row that doesn't exist means the rows read are gone. Throwing undoes the
    // merge, and the next compression reads again. (Number 0 is `y-dexie`'s own note of its runs.)
    if (typeof key === 'number' && key > 0) {
      throw new Error('Compression stopped: it read old rows that are gone');
    }
    if (receivedUpdates.has(row.u)) row.received = 1;
    const replacement = updateReplacements.get(row.u);
    if (replacement !== undefined) row.r = replacement;
  });
}

/**
 * Saves `doc` under `key` (from `contentKey`) and loads what is stored there into it.
 * `y-dexie` owns the doc it persists, so the caller's doc is bridged to it rather than
 * replaced: `y-dexie` destroying its doc never touches the caller's. The handle detaches by
 * itself when the stored row is deleted or its content replaced (here, in another tab or by a
 * committed transaction) and when the caller's doc is destroyed.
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

  let detached = false;
  let loaded = false;
  let saveFailed = false;
  const saveErrorListeners = new Set<(error: unknown) => void>();
  let replacement = 0;
  const replacedListeners = new Set<() => void>();
  let stored: Y.Doc | undefined;
  let stopWatching: (() => void) | undefined;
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
    replacedListeners.clear();
    stopWatching?.();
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
  // While we hold a reference, `y-dexie`'s doc is destroyed only when the row is gone or its content
  // was replaced. Until that was noticed, edits here (or in another tab) were still written as
  // update rows for the old content; every such write was queued before this point, so the removal
  // runs after them. It comes before the listeners, which may attach a new doc.
  const onStoredDestroy = () => {
    const replaced = stored !== undefined && replacedDocs.has(stored);
    const listeners = replaced ? [...replacedListeners] : [];
    void detach(replaced ? new Error('Content was replaced') : undefined);
    void removeLeftoverUpdates(db, key).catch(() => undefined);
    for (const listener of listeners) listener();
  };
  doc.on('destroy', onCallerDestroy);

  const load = async () => {
    // `y-dexie` destroys a doc whose row is missing, so the row comes first. One transaction,
    // so two attaches for the same key can't both add it.
    const loading = await db.transaction('rw', contentTables(db), async () => {
      const row = await db.contents.get(key);
      if (!row) await db.contents.add({ key });
      const found = row?.replacement ?? 0;
      // A tab that closed before it heard of a replacement may have left some.
      if (found > 0) await deleteOtherReplacements(db, key, found);
      return found;
    });
    if (detached) return;

    const getStored = () => DexieYProvider.getOrCreateDocument(db, 'contents', 'doc', key);
    let current = getStored();
    // `y-dexie` returns the doc it has open, which may still hold the content from before.
    if ((replacementOf.get(current) ?? loading) !== loading) {
      destroyReplaced(current);
      current = getStored();
    }
    replacementOf.set(current, loading);
    // Before the load: `y-dexie` saves an update from its own listener, which must come second.
    // Never removed: every attach of this key shares the doc, and so this one listener.
    current.on('updateV2', markUpdate);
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
    // A delete and add in one transaction looks to `y-dexie` as if nothing was deleted, so
    // replacements are watched for here. It does notice a missing row itself.
    const watch = liveQuery(() => db.contents.get(key)).subscribe({
      next: (row) => {
        if (row && (row.replacement ?? 0) !== loading) destroyReplaced(current);
      },
      // `y-dexie` reads the same row, and reports what goes wrong.
      error: () => undefined,
    });
    stopWatching = () => watch.unsubscribe();
    await provider.whenLoaded;
    if (detached) return;

    Y.applyUpdate(doc, Y.encodeStateAsUpdate(current), BRIDGE);
    Y.applyUpdate(current, Y.encodeStateAsUpdate(doc), BRIDGE);
    current.on('update', toCaller);
    doc.on('update', toStored);
    replacement = loading;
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
    get replacement() {
      return replacement;
    },
    onReplaced(listener) {
      if (detached) return () => undefined;
      replacedListeners.add(listener);
      return () => {
        replacedListeners.delete(listener);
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

/**
 * Replaces what is stored under `key` with `doc`, the server's version, which therefore doesn't
 * count as waiting. Every doc attached to the old content, in any tab, detaches and hears of it
 * (`onReplaced`). Inside a transaction that includes `contentTables(db)` it joins that transaction
 * and rolls back with it.
 */
export async function replaceContent(db: ContentDatabase, key: string, doc: Y.Doc): Promise<void> {
  if (!KEY.test(key)) throw new Error(`Not a content key: ${JSON.stringify(key)}`);
  await inContentTransaction(db, async () => {
    const replacement = ((await db.contents.get(key))?.replacement ?? 0) + 1;
    // `y-dexie`'s update rows go with the row.
    await db.contents.delete(key);
    await db.contentUploads.delete(key);
    await db.contents.add({ key, replacement, doc });
    const through = await lastRowNumber(db, key);
    // An empty doc has no update to record.
    if (through !== undefined) await db.contentUploads.add({ key, through });
  });
}

/**
 * What tells whether `key`'s content changed on this device since an earlier look: how often it was
 * replaced, and the number of its last row that is waiting (`WaitingContent`), or 0. Joins a
 * surrounding transaction.
 */
export function contentStamp(
  db: ContentDatabase,
  key: string,
): Promise<{ replacement: number; lastOwn: number }> {
  return inContentTransaction(db, async () => ({
    replacement: (await db.contents.get(key))?.replacement ?? 0,
    lastOwn: (await lastWaitingRow(db, key)) ?? 0,
  }));
}

/** Deletes the update rows of `key` that were made in content other than `replacement`. */
async function deleteOtherReplacements(
  db: ContentDatabase,
  key: string,
  replacement: number,
): Promise<void> {
  await db
    .table<UpdateRow, number>(UPDATES_TABLE)
    .where('k')
    .equals(key)
    .filter(({ r }) => r !== undefined && r !== replacement)
    .delete();
}

/** Deletes the update rows left for `key` by content that has since been deleted or replaced. */
function removeLeftoverUpdates(db: ContentDatabase, key: string): Promise<void> {
  return db.transaction('rw', contentTables(db), async () => {
    const row = await db.contents.get(key);
    if (row) await deleteOtherReplacements(db, key, row.replacement ?? 0);
    else await db.table(UPDATES_TABLE).where('k').equals(key).delete();
  });
}

/**
 * Joins the surrounding transaction, or makes one. Inside a transaction, Dexie itself rejects
 * a table that transaction doesn't include.
 */
async function inContentTransaction<T>(db: ContentDatabase, work: () => Promise<T>): Promise<T> {
  return await (Dexie.currentTransaction ? work() : db.transaction('rw', contentTables(db), work));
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

/** The number of `key`'s last update row. */
async function lastRowNumber(db: ContentDatabase, key: string): Promise<number | undefined> {
  const ofKey = db.table<UpdateRow, number>(UPDATES_TABLE).where('k').equals(key);
  return (await ofKey.reverse().limit(1).primaryKeys())[0];
}

/** What `key`'s record says, and the update rows saved since, in order. */
async function rowsAfterRecord(
  db: ContentDatabase,
  key: string,
): Promise<{ recorded: number; rows: UpdateRow[] }> {
  const recorded = (await db.contentUploads.get(key))?.through ?? 0;
  const last = (await lastRowNumber(db, key)) ?? 0;
  // Nearly every document: the one number was enough.
  if (last <= recorded) return { recorded, rows: [] };
  const updates = db.table<UpdateRow, number>(UPDATES_TABLE);
  const numbers = await updates.where('k').equals(key).primaryKeys();
  const rows = await updates.bulkGet(numbers.filter((i) => i > recorded));
  return { recorded, rows: rows.filter((row) => row !== undefined) };
}

/** The number of `key`'s last row that is waiting, if any is. */
async function lastWaitingRow(db: ContentDatabase, key: string): Promise<number | undefined> {
  return (await rowsAfterRecord(db, key)).rows.findLast((row) => !row.received)?.i;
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
      const last = await lastWaitingRow(db, key);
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
