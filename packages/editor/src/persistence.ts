// Local persistence of document content (ADR 0005). Content lives in the metadata database,
// in a table `y-dexie` manages, so clearing it can join the transaction that removes the
// document's metadata. This is the only module that imports `y-dexie`; it imports nothing else
// from this package, so `@coauthor/sync` can use it without loading the Tiptap schema.

import type { DocumentKind } from '@coauthor/shared';
import { Dexie, liveQuery, type DBCore, type Table } from 'dexie';
import yDexie, { DexieYProvider } from 'y-dexie';
import * as Y from 'yjs';

/** The content table, for the database's `version(n).stores()`. */
export const CONTENT_STORES = { contents: 'key, doc: Y.Doc' };

/** The upload records table, for a database version after the one with CONTENT_STORES. */
export const CONTENT_UPLOAD_STORES = { contentUploads: 'key' };

/** The bases table, for a database version after the one with CONTENT_UPLOAD_STORES. */
export const CONTENT_BASE_STORES = { contentBases: 'key' };

/** `y-dexie`'s addon, with what we add to the saving of its rows, for the database's `addons`. */
export const contentAddon = (db: Dexie): void => {
  yDexie(db);
  // Inside Dexie's cache of live queries (0).
  db.use({ stack: 'dbcore', name: 'rejectFailedAdd', level: -1, create: rejectFailedAdd });
  // Outside Dexie's hooks (2), and inside `y-dexie`'s own part (50).
  db.use({ stack: 'dbcore', name: 'refuseReplaced', level: 10, create: refuseReplaced });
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

/**
 * A document's content from when this device was last in step with the server, as an update for
 * `Y.applyUpdate`: what edits made since are compared with (overlapping edits design, §2).
 */
export type ContentBaseRow = { key: string; state: Uint8Array };

export type ContentDatabase = Dexie & {
  contents: Table<ContentRow, string>;
  contentUploads: Table<ContentUploadRow, string>;
  contentBases: Table<ContentBaseRow, string>;
};

/** The tables a transaction must include for `clearPersistence` to join it. */
export function contentTables(db: ContentDatabase): Table[] {
  return [db.contents, db.table(UPDATES_TABLE), db.contentUploads, db.contentBases];
}

export type PersistenceHandle = {
  /** Resolves once the stored content is in the doc; rejects if that can no longer happen. */
  whenSynced: Promise<void>;
  /** Stops saving the doc. Stored content stays. Idempotent. */
  detach(): Promise<void>;
  /**
   * Whether an edit failed to save on this device (storage full, database closed) and the device
   * still lacks something of the doc. The edit stays in the doc, never discarded, and is saved
   * again until that works. Also over once the content is removed from the device. A failed load
   * rejects `whenSynced` instead.
   */
  readonly saveFailed: boolean;
  /**
   * Calls `listener` with each failed save of an edit after the content loaded; trying again tells
   * nothing. Returns an unsubscribe.
   */
  onSaveError(listener: (error: unknown) => void): () => void;
  /** Calls `listener` when `saveFailed` changes, either way. Returns an unsubscribe. */
  onSaveFailedChange(listener: () => void): () => void;
  /**
   * Saves now what a failed save left out, or joins the try in progress. Resolves whether the
   * device has everything (`!saveFailed`). Never rejects.
   */
  saveMissing(): Promise<boolean>;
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
 */
type UpdateRow = { i: number; k: string; u: Uint8Array; received?: 1 };

/**
 * A row of ours in the same table, once `key`'s content was replaced: the same `replacement` as in
 * its `ContentRow`. `y-dexie` saves an update in a transaction with this table only, so this is
 * where that transaction can see whether the content is still the one the update was made in
 * (`refuseReplaced`). Without a `k`, nothing that reads a key's updates finds it. `y-dexie` keeps
 * rows with a string for number to hold its merging back, but only by fields this one lacks.
 */
type ReplacementMarker = { i: string; replacement: number };
const markerNumber = (key: string) => `replaced:${key}`;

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
/** Which of those docs each update was made in, by the array it saves. */
const madeIn = new WeakMap<Uint8Array, Y.Doc>();
const markUpdate = (update: Uint8Array, origin: unknown, stored: Y.Doc) => {
  if (origin === RECEIVED) receivedUpdates.add(update);
  madeIn.set(update, stored);
};

/** Why an update wasn't saved: its content was replaced since the doc it was made in loaded. */
class ReplacedError extends Error {
  override name = 'ReplacedError';
}

/**
 * Has the database refuse an update made in content that was replaced since. It asks in the
 * transaction that saves the update, so the new content never holds it, not even for a moment in
 * which another doc could load it. A `creating` hook can't wait for the answer. Aborting from
 * one instead fails the write itself, which breaks Dexie's cache of live queries.
 */
function refuseReplaced(core: DBCore): Partial<DBCore> {
  return {
    ...core,
    table(name) {
      const table = core.table(name);
      if (name !== UPDATES_TABLE) return table;
      return {
        ...table,
        mutate(request) {
          // `y-dexie` saves each update by itself.
          const row = request.type === 'add' ? (request.values[0] as UpdateRow) : undefined;
          const stored = row && madeIn.get(row.u);
          if (!stored) return table.mutate(request);
          return table
            .get({ trans: request.trans, key: markerNumber(row.k) })
            .then((marker: ReplacementMarker | undefined) => {
              if ((marker?.replacement ?? 0) !== replacementOf.get(stored)) {
                throw new ReplacedError('Content was replaced');
              }
              return table.mutate(request);
            });
        },
      };
    },
  };
}

/**
 * Has a request to save an update reject when it fails, as in WebKit on a full device (full device
 * findings). Without this, two things above it go wrong:
 *
 * - Dexie's cache of live queries keeps an empty entry. Every live query of the table then fails in
 *   this tab until a reload: other tabs' edits stop arriving, and no document opens. Fixed in Dexie
 *   after 4.4.7: https://github.com/dexie/Dexie.js/commit/cd75b12c830096c9e83a69d1aa68166d76bbb899
 * - `y-dexie` doesn't check the update it saves with a new row (`saveContent`, `replaceContent`), so
 *   the content would be stored empty without an error. This one stays when Dexie is upgraded.
 */
function rejectFailedAdd(core: DBCore): Partial<DBCore> {
  return {
    ...core,
    table(name) {
      const table = core.table(name);
      if (name !== UPDATES_TABLE) return table;
      return {
        ...table,
        mutate: (request) =>
          table.mutate(request).then((response) => {
            // Each request here adds one update, so its failure is the whole request's.
            const failure = response.failures[0];
            if (request.type === 'add' && failure) throw failure;
            return response;
          }),
      };
    },
  };
}

/** How long after a failed check on what another tab saved the next one comes. */
const FORWARD_RETRY_MS = 1000;

/**
 * How long after a failed save, and after each try that fails, the next try comes; the last one
 * repeats. The error doesn't matter: browsers differ in it, and in Firefox a try can fail although
 * there is room again (full device findings).
 */
const SAVE_RETRY_MS = [1000, 2000, 4000, 8000, 16_000, 30_000];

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
 * Has `db` mark the rows of received updates, in the same write that saves them, and refuse a
 * merged row that a compression made from old rows.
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
 * it. Such changes never count as waiting (`waitingContent`). `saveRetryMs` is for tests.
 */
export function attachPersistence(
  db: ContentDatabase,
  doc: Y.Doc,
  key: string,
  {
    isFromServer = () => false,
    saveRetryMs = SAVE_RETRY_MS,
  }: { isFromServer?: (origin: unknown) => boolean; saveRetryMs?: readonly number[] } = {},
): PersistenceHandle {
  if (!KEY.test(key)) throw new Error(`Not a content key: ${JSON.stringify(key)}`);

  let detached = false;
  let loaded = false;
  let saveFailed = false;
  const saveErrorListeners = new Set<(error: unknown) => void>();
  const saveFailedListeners = new Set<() => void>();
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
  // `y-dexie` may load a replacement into the doc it already had, before the watch below hears of
  // it. So what it loads goes to the caller only once the content turns out, after that, to still
  // be the same.
  const toForward: Uint8Array[] = [];
  let forwarding = false;
  const forward = async () => {
    if (forwarding) return;
    forwarding = true;
    try {
      while (toForward.length > 0) {
        const loadedBefore = toForward.length;
        const row = await db.contents.get(key);
        // Whoever noticed it is gone detaches this.
        if (detached || !row || (row.replacement ?? 0) !== replacement) return;
        for (const update of toForward.splice(0, loadedBefore)) Y.applyUpdate(doc, update, BRIDGE);
      }
    } finally {
      forwarding = false;
    }
  };
  let forwardRetry: ReturnType<typeof setTimeout> | undefined;
  /** Forwards what is in line. If the database can't be read, it stays there for the next try. */
  const forwardOrRetry = () => {
    forward().catch(() => {
      if (detached || forwardRetry !== undefined) return;
      forwardRetry = setTimeout(() => {
        forwardRetry = undefined;
        forwardOrRetry();
      }, FORWARD_RETRY_MS);
    });
  };
  const toCaller = (update: Uint8Array, origin: unknown) => {
    if (origin === BRIDGE || origin === RECEIVED) return;
    toForward.push(update);
    if (loaded) forwardOrRetry();
  };

  /** How many saves have failed, to tell whether one did during a try. */
  let failures = 0;
  /** How many tries have failed since the device last had everything. */
  let triesFailed = 0;
  let saveRetry: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<boolean> | undefined;
  const scheduleSave = () => {
    if (detached || !saveFailed || saveRetry !== undefined) return;
    const delay = saveRetryMs[Math.min(triesFailed, saveRetryMs.length - 1)];
    saveRetry = setTimeout(() => {
      saveRetry = undefined;
      void saveMissing();
    }, delay);
  };
  // An update that was saved, whoever's, is a sign of room: Dexie tells of each commit. It may be
  // room for a letter only, so after a try that fails, the next ones that are saved start none for a
  // while: each try reads the whole document.
  let ignoreSavesUntil = 0;
  const updatesPart = `idb://${db.name}/${UPDATES_TABLE}/`;
  const onStorageMutated = (parts: object) => {
    if (performance.now() < ignoreSavesUntil) return;
    if (!Object.keys(parts).some((part) => part.startsWith(updatesPart))) return;
    void saveMissing().then((saved) => {
      if (!saved) ignoreSavesUntil = performance.now() + (saveRetryMs[0] ?? 0);
    });
  };
  const setSaveFailed = (failed: boolean) => {
    if (saveFailed === failed) return;
    saveFailed = failed;
    if (failed) Dexie.on('storagemutated', onStorageMutated);
    else stopSaving();
    for (const listener of [...saveFailedListeners]) listener();
  };
  const stopSaving = () => {
    clearTimeout(saveRetry);
    saveRetry = undefined;
    triesFailed = 0;
    ignoreSavesUntil = 0;
    Dexie.on.storagemutated.unsubscribe(onStorageMutated);
  };
  const saveMissing = (): Promise<boolean> => {
    if (detached || !saveFailed || stored === undefined) return Promise.resolve(!saveFailed);
    if (saving !== undefined) return saving;
    const failuresBefore = failures;
    saving = saveWhatIsMissing(db, key, stored, replacement)
      .then(
        // One that failed meanwhile may not be in what was saved.
        () => failures === failuresBefore,
        () => false,
      )
      .then((everything) => {
        saving = undefined;
        if (detached) return !saveFailed;
        if (everything) {
          setSaveFailed(false);
        } else if (saveRetry === undefined) {
          // Otherwise this try came in between, and the next one stays when it was due.
          triesFailed += 1;
          scheduleSave();
        }
        return !saveFailed;
      });
    return saving;
  };

  const detach = (reason: unknown = new Error('Persistence was detached before it loaded')) => {
    if (detached) return Promise.resolve();
    detached = true;
    clearTimeout(forwardRetry);
    stopSaving();
    settle?.reject(reason);
    saveErrorListeners.clear();
    saveFailedListeners.clear();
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
  // was replaced. Until it noticed a missing row, edits here (or in another tab) were still written
  // as update rows for the deleted row; every such write was queued before this point, so the
  // removal runs after them. (After a replacement they are refused.)
  const onStoredDestroy = () => {
    const replaced = stored !== undefined && replacedDocs.has(stored);
    const listeners = replaced ? [...replacedListeners] : [];
    // Removed from the device, the content has nothing left to save.
    if (!replaced) setSaveFailed(false);
    void detach(replaced ? new Error('Content was replaced') : undefined);
    void removeOrphanedUpdates(db, key).catch(() => undefined);
    for (const listener of listeners) listener();
  };
  doc.on('destroy', onCallerDestroy);

  const load = async () => {
    // `y-dexie` destroys a doc whose row is missing, so the row comes first. One transaction,
    // so two attaches for the same key can't both add it.
    const loading = await db.transaction('rw', contentTables(db), async () => {
      const row = await db.contents.get(key);
      if (!row) await db.contents.add({ key });
      return row?.replacement ?? 0;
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
      // A save refused because the content was replaced isn't a device that can't save.
      if (!loaded || detached || error instanceof ReplacedError) return;
      failures += 1;
      setSaveFailed(true);
      scheduleSave();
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

    const content = Y.encodeStateAsUpdate(current);
    current.on('update', toCaller);
    // As in `forward`: what was loaded may already be a replacement.
    const row = await db.contents.get(key);
    if (detached) return;
    if (row && (row.replacement ?? 0) !== loading) {
      destroyReplaced(current);
      return;
    }
    Y.applyUpdate(doc, content, BRIDGE);
    Y.applyUpdate(current, Y.encodeStateAsUpdate(doc), BRIDGE);
    doc.on('update', toStored);
    replacement = loading;
    loaded = true;
    forwardOrRetry();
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
    onSaveFailedChange(listener) {
      if (detached) return () => undefined;
      saveFailedListeners.add(listener);
      return () => {
        saveFailedListeners.delete(listener);
      };
    },
    saveMissing,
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
 * Saves what the device lacks of `stored`, `y-dexie`'s doc for `key`, as one update. Later edits
 * build on one that failed to save, so without it they can't be read back either. Writes nothing
 * if nothing is missing, or if the content was removed or replaced since `replacement`.
 */
function saveWhatIsMissing(
  db: ContentDatabase,
  key: string,
  stored: Y.Doc,
  replacement: number,
): Promise<void> {
  return db.transaction('rw', contentTables(db), async () => {
    const row = await db.contents.get(key);
    if (!row || (row.replacement ?? 0) !== replacement) return;
    const updates = db.table<UpdateRow, number>(UPDATES_TABLE);
    const onDevice = new Y.Doc();
    for (const { u } of await updates.where('k').equals(key).toArray()) {
      Y.applyUpdateV2(onDevice, u);
    }
    const has = Y.snapshot(onDevice);
    const from = Y.encodeStateVector(onDevice);
    onDevice.destroy();
    // Every such update names all deletions, so only the snapshot tells whether it adds anything.
    if (Y.snapshotContainsUpdate(has, Y.encodeStateAsUpdate(stored, from))) return;
    const u = Y.encodeStateAsUpdateV2(stored, from);
    madeIn.set(u, stored);
    // As `y-dexie` writes its rows; the database numbers them. `f` marks a local update.
    await updates.add({ k: key, u, f: 1 } as unknown as UpdateRow);
  });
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
    await db.contentBases.delete(key);
    await db.contents.add({ key, replacement, doc });
    await db
      .table<ReplacementMarker, string>(UPDATES_TABLE)
      .put({ i: markerNumber(key), replacement });
    const through = await lastRowNumber(db, key);
    // An empty doc has no update to record.
    if (through !== undefined) await db.contentUploads.add({ key, through });
  });
}

/**
 * Saves `state` as `key`'s base (`ContentBaseRow`), unless it has one: the first is from before
 * every edit that waits. Saves nothing if the content was removed from the device, or replaced
 * since `replacement` (`PersistenceHandle.replacement`). Joins a surrounding transaction.
 */
export async function saveBase(
  db: ContentDatabase,
  key: string,
  state: Uint8Array,
  replacement: number,
): Promise<void> {
  await inContentTransaction(db, async () => {
    const row = await db.contents.get(key);
    if (row === undefined || (row.replacement ?? 0) !== replacement) return;
    if ((await db.contentBases.get(key)) === undefined) await db.contentBases.add({ key, state });
  });
}

/** Deletes `key`'s base, if it has one. Joins a surrounding transaction. */
export async function removeBase(db: ContentDatabase, key: string): Promise<void> {
  await inContentTransaction(db, () => db.contentBases.delete(key));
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
  return inContentTransaction(db, () => readStamp(db, key), 'r');
}

async function readStamp(
  db: ContentDatabase,
  key: string,
): Promise<{ replacement: number; lastOwn: number }> {
  return {
    replacement: (await db.contents.get(key))?.replacement ?? 0,
    lastOwn: (await lastWaitingRow(db, key)) ?? 0,
  };
}

/**
 * What is stored under `key`, as an update for `Y.applyUpdate` (null if nothing is), and its
 * `contentStamp` from the same moment: every edit up to `lastOwn` is in the update, also one from
 * another tab that hasn't reached the docs open here. Joins a surrounding transaction.
 */
export async function storedContent(
  db: ContentDatabase,
  key: string,
): Promise<{ replacement: number; lastOwn: number; update: Uint8Array | null }> {
  const { stamp, rows } = await inContentTransaction(
    db,
    async () => ({
      stamp: await readStamp(db, key),
      // Only updates have a `k`: neither our marker nor `y-dexie`'s own note is among them.
      rows: await db.table<UpdateRow, number>(UPDATES_TABLE).where('k').equals(key).toArray(),
    }),
    'r',
  );
  if (rows.length === 0) return { ...stamp, update: null };
  const doc = new Y.Doc();
  // One by one into a doc, as `y-dexie` loads them.
  for (const { u } of rows) Y.applyUpdateV2(doc, u);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return { ...stamp, update };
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
async function inContentTransaction<T>(
  db: ContentDatabase,
  work: () => Promise<T>,
  mode: 'r' | 'rw' = 'rw',
): Promise<T> {
  return await (Dexie.currentTransaction ? work() : db.transaction(mode, contentTables(db), work));
}

/**
 * Deletes a document's content and comments, with their stored updates, upload records and base.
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
    await db.table<ReplacementMarker, string>(UPDATES_TABLE).bulkDelete(keys.map(markerNumber));
    await db.contentUploads.bulkDelete(keys);
    await db.contentBases.bulkDelete(keys);
  });
}

/** Deletes every document's content and comments (sign-out). Joins a surrounding transaction. */
export async function clearAllPersistence(db: ContentDatabase): Promise<void> {
  await inContentTransaction(db, async () => {
    // This empties `y-dexie`'s updates table too, with our markers.
    await db.contents.clear();
    await db.contentUploads.clear();
    await db.contentBases.clear();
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
