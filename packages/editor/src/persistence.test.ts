import 'fake-indexeddb/auto';
import { Dexie, type Table } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compressYDocs } from 'y-dexie';
import * as Y from 'yjs';
import {
  attachPersistence,
  clearAllPersistence,
  clearPersistence,
  CONTENT_BASE_STORES,
  CONTENT_STORES,
  CONTENT_UPLOAD_STORES,
  contentAddon,
  contentStamp,
  contentTables,
  markUploaded,
  removeBase,
  replaceContent,
  saveBase,
  saveContent,
  settleReceived,
  storedContent,
  waitingContent,
  type ContentBaseRow,
  type ContentRow,
  type ContentUploadRow,
} from './persistence';
import { countRequests } from './test/count-requests';

class TestDatabase extends Dexie {
  declare readonly contents: Table<ContentRow, string>;
  declare readonly contentUploads: Table<ContentUploadRow, string>;
  declare readonly contentBases: Table<ContentBaseRow, string>;
  declare readonly meta: Table<{ id: string }, string>;

  constructor(name: string) {
    super(name, { addons: [contentAddon] });
    this.version(1).stores({
      ...CONTENT_STORES,
      ...CONTENT_UPLOAD_STORES,
      ...CONTENT_BASE_STORES,
      meta: 'id',
    });
  }
}

type UpdateRow = { i: number; k: string; u: Uint8Array };

let name: string;
let db: TestDatabase;

beforeEach(() => {
  name = `persistence-${crypto.randomUUID()}`;
  db = new TestDatabase(name);
});

afterEach(async () => {
  await db.delete();
});

// Lets y-dexie's live queries see what was just written.
const wait = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

const updates = () => db.table<UpdateRow, number>('$contents.doc_updates');
const updateRowsFor = (key: string) => updates().where('k').equals(key).count();

/**
 * Has the request that saves the next update fail, as in WebKit on a full device. There must be a
 * saved update already: the next one gets its number, which is a real error.
 */
const failNextUpdate = async () => {
  const [taken] = await updates().toCollection().primaryKeys();
  const add = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'add')?.value as (
    this: IDBObjectStore,
    row: object,
  ) => IDBRequest<IDBValidKey>;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
    this: IDBObjectStore,
    row: object,
  ) {
    if (this.name !== '$contents.doc_updates') return add.call(this, row);
    spy.mockRestore();
    return add.call(this, { ...row, i: taken });
  });
};

const text = (doc: Y.Doc) => doc.getText('t').toJSON();

/** Stores `value` as the content under `key`, then lets go of it. */
const write = async (key: string, value: string) => {
  const doc = new Y.Doc();
  const handle = attachPersistence(db, doc, key);
  await handle.whenSynced;
  doc.getText('t').insert(0, value);
  await wait();
  await handle.detach();
  await wait();
};

/** A new doc holding what is stored under `key`. */
const read = async (key: string) => {
  const doc = new Y.Doc();
  const handle = attachPersistence(db, doc, key);
  await handle.whenSynced;
  await handle.detach();
  return text(doc);
};

describe('content persistence', () => {
  it('restores content in a later doc', async () => {
    const id = crypto.randomUUID();
    await write(id, 'hello');
    expect(await read(id)).toBe('hello');
  });

  it('keeps content and comments apart', async () => {
    const id = crypto.randomUUID();
    await write(id, 'content');
    await write(`${id}:comments`, 'comments');
    expect(await read(id)).toBe('content');
    expect(await read(`${id}:comments`)).toBe('comments');
  });

  it('rejects keys that are not a document’s', async () => {
    const id = crypto.randomUUID();
    for (const key of ['not-a-uuid', id.toUpperCase(), `${id}:content`, '']) {
      expect(() => attachPersistence(db, new Y.Doc(), key), key).toThrow(/key/);
    }
    await wait();
    expect(await db.contents.count()).toBe(0);
  });

  it('detach is idempotent', async () => {
    const id = crypto.randomUUID();
    const handle = attachPersistence(db, new Y.Doc(), id);
    await handle.whenSynced;
    await handle.detach();
    await expect(handle.detach()).resolves.toBeUndefined();
  });

  it('clears both of a document’s rows', async () => {
    const id = crypto.randomUUID();
    await write(id, 'content');
    await write(`${id}:comments`, 'comments');
    await clearPersistence(db, id);
    expect(await db.contents.count()).toBe(0);
    expect(await updates().count()).toBe(0);
  });

  it('clears a document that was never stored', async () => {
    await expect(clearPersistence(db, crypto.randomUUID())).resolves.toBeUndefined();
  });

  it('stops saving a doc that was attached when it is cleared', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    await attachPersistence(db, doc, id).whenSynced;
    doc.getText('t').insert(0, 'before');
    await wait();
    await clearPersistence(db, id);
    await wait();
    expect(() => doc.getText('t').insert(0, 'after')).not.toThrow();
    await wait();
    expect(await db.contents.get(id)).toBeUndefined();
    expect(await updateRowsFor(id)).toBe(0);
  });

  it('settles whenSynced when detached before it loads', async () => {
    const handle = attachPersistence(db, new Y.Doc(), crypto.randomUUID());
    await handle.detach();
    await expect(handle.whenSynced).rejects.toThrow(/detached/);
  });

  it('detaches when its doc is destroyed', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    const handle = attachPersistence(db, doc, id);
    doc.destroy();
    await expect(handle.whenSynced).rejects.toThrow(/detached/);
  });

  it('stops saving once its loaded doc is destroyed', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    await attachPersistence(db, doc, id).whenSynced;
    doc.getText('t').insert(0, 'kept');
    await wait();
    const rows = await updateRowsFor(id);
    doc.destroy();
    await wait();
    expect(await updateRowsFor(id)).toBe(rows);
    expect(await read(id)).toBe('kept');
  });

  it('detaches when another tab clears it', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    await attachPersistence(db, doc, id).whenSynced;
    doc.getText('t').insert(0, 'before');
    await wait();

    const otherTab = new TestDatabase(name);
    try {
      await clearPersistence(otherTab, id);
      await wait(300);
      expect(() => doc.getText('t').insert(0, 'typed later')).not.toThrow();
      await wait(200);
      expect(await db.contents.get(id)).toBeUndefined();
      expect(await updateRowsFor(id)).toBe(0);
    } finally {
      otherTab.close();
    }
  });

  it('leaves no update rows for an edit made right after a clear', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    await attachPersistence(db, doc, id).whenSynced;
    doc.getText('t').insert(0, 'before');
    await wait();

    await clearPersistence(db, id);
    doc.getText('t').insert(0, 'typed at once');
    await wait(300);

    expect(await db.contents.get(id)).toBeUndefined();
    expect(await updateRowsFor(id)).toBe(0);
  });

  it('leaves no update rows for an edit made right after another tab clears', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    await attachPersistence(db, doc, id).whenSynced;
    doc.getText('t').insert(0, 'before');
    await wait();

    const otherTab = new TestDatabase(name);
    try {
      await clearPersistence(otherTab, id);
      doc.getText('t').insert(0, 'typed at once');
      await wait(300);

      expect(await db.contents.get(id)).toBeUndefined();
      expect(await updateRowsFor(id)).toBe(0);
    } finally {
      otherTab.close();
    }
  });

  it('writes one update row per edit', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    const handle = attachPersistence(db, doc, id);
    await handle.whenSynced;
    await wait();
    const before = await updateRowsFor(id);

    doc.getText('t').insert(0, 'x');
    await wait(200);

    expect(await updateRowsFor(id)).toBe(before + 1);
    await handle.detach();
  });

  it('starts empty after a clear and saves again', async () => {
    const id = crypto.randomUUID();
    await write(id, 'hello');
    await clearPersistence(db, id);

    const doc = new Y.Doc();
    const handle = attachPersistence(db, doc, id);
    await handle.whenSynced;
    expect(text(doc)).toBe('');
    doc.getText('t').insert(0, 'again');
    await wait();
    await handle.detach();
    await wait();

    expect(await read(id)).toBe('again');
  });

  describe('in a surrounding transaction', () => {
    const seed = async (id: string) => {
      await db.meta.put({ id });
      await write(id, 'secret');
      await write(`${id}:comments`, 'remark');
    };

    it('commits with a surrounding transaction', async () => {
      const id = crypto.randomUUID();
      await seed(id);
      expect(await updateRowsFor(id)).toBeGreaterThan(0);

      await db.transaction('rw', [db.meta, ...contentTables(db)], async () => {
        await db.meta.delete(id);
        await clearPersistence(db, id);
      });

      expect(await db.meta.get(id)).toBeUndefined();
      expect(await db.contents.count()).toBe(0);
      expect(await updateRowsFor(id)).toBe(0);
      expect(await updateRowsFor(`${id}:comments`)).toBe(0);
    });

    it('rolls back with a surrounding transaction', async () => {
      const id = crypto.randomUUID();
      await seed(id);
      const contents = await db.contents.count();
      const rows = await updateRowsFor(id);
      const commentRows = await updateRowsFor(`${id}:comments`);
      expect(rows).toBeGreaterThan(0);

      await expect(
        db.transaction('rw', [db.meta, ...contentTables(db)], async () => {
          await db.meta.delete(id);
          await clearPersistence(db, id);
          throw new Error('abort');
        }),
      ).rejects.toThrow('abort');

      expect(await db.meta.get(id)).toEqual({ id });
      expect(await db.contents.count()).toBe(contents);
      expect(await updateRowsFor(id)).toBe(rows);
      expect(await updateRowsFor(`${id}:comments`)).toBe(commentRows);
      expect(await read(id)).toBe('secret');
    });

    it('refuses a transaction without the content tables', async () => {
      const id = crypto.randomUUID();
      await seed(id);

      await expect(
        db.transaction('rw', db.meta, async () => {
          await db.meta.delete(id);
          await clearPersistence(db, id);
        }),
      ).rejects.toMatchObject({ name: 'NotFoundError' });

      expect(await db.meta.get(id)).toEqual({ id });
      expect(await db.contents.get(id)).toBeDefined();
    });
  });

  it('clears every document’s content and nothing else', async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await write(first, 'one');
    await write(`${second}:comments`, 'two');
    await db.meta.put({ id: first });

    await clearAllPersistence(db);

    expect(await db.contents.count()).toBe(0);
    expect(await updates().count()).toBe(0);
    expect(await db.meta.toArray()).toEqual([{ id: first }]);
  });

  it('rejects a key in place of a document ID', async () => {
    const id = crypto.randomUUID();
    await write(id, 'kept');
    await expect(clearPersistence(db, `${id}:comments`)).rejects.toThrow(/document ID/);
    await expect(clearPersistence(db, id.toUpperCase())).rejects.toThrow(/document ID/);
    expect(await read(id)).toBe('kept');
  });

  describe('a failed save', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const full = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    /** Nothing more can be saved, until `mockRestore` makes room. */
    const fill = () => vi.spyOn(updates(), 'add').mockRejectedValue(full());

    /** What the device gives back for `key`, without the docs open here. */
    const onDevice = async (key: string) => {
      const doc = new Y.Doc();
      const { update } = await storedContent(db, key);
      if (update) Y.applyUpdate(doc, update);
      return text(doc);
    };

    /** An attached doc with "one two " saved. */
    const open = async (saveRetryMs: readonly number[] = [20]) => {
      const id = crypto.randomUUID();
      const doc = new Y.Doc();
      const handle = attachPersistence(db, doc, id, { saveRetryMs });
      await handle.whenSynced;
      const t = doc.getText('t');
      t.insert(0, 'one two ');
      await vi.waitFor(async () => expect(await onDevice(id)).toBe('one two '));
      return { id, doc, handle, t };
    };

    const untilFailed = (handle: { saveFailed: boolean }) =>
      vi.waitFor(() => expect(handle.saveFailed).toBe(true));
    const untilSaved = (handle: { saveFailed: boolean }) =>
      vi.waitFor(() => expect(handle.saveFailed).toBe(false));

    it('is saved again, with everything typed since', async () => {
      const { id, handle, t } = await open();
      const otherTab = new TestDatabase(name);
      const tabDoc = new Y.Doc();
      const tabHandle = attachPersistence(otherTab, tabDoc, id);
      await tabHandle.whenSynced;

      const spy = fill();
      t.insert(t.length, 'failed ');
      t.delete(0, 4);
      await untilFailed(handle);
      spy.mockRestore();
      t.insert(t.length, 'later ');

      await untilSaved(handle);
      await vi.waitFor(async () => expect(await onDevice(id)).toBe('two failed later '));
      await vi.waitFor(() => expect(text(tabDoc)).toBe('two failed later '));
      // It may be the server's or not: until that is asked, it counts as waiting.
      expect((await waitingContent(db)).map(({ documentId }) => documentId)).toEqual([id]);
      await Promise.all([handle.detach(), tabHandle.detach()]);
      otherTab.close();
    });

    it('is saved again when only a deletion failed', async () => {
      const { id, handle, t } = await open();
      const spy = fill();
      t.delete(0, 4);
      await untilFailed(handle);
      spy.mockRestore();
      await vi.waitFor(async () => expect(await onDevice(id)).toBe('two '));
      await untilSaved(handle);
      await handle.detach();
    });

    it('is tried again until it works, however much is typed meanwhile', async () => {
      const { handle, t } = await open([20, 60_000]);
      const spy = fill();
      const tries = vi.spyOn(db, 'transaction');
      t.insert(0, 'a');
      await vi.waitFor(() => expect(tries).toHaveBeenCalledTimes(1));
      await handle.saveMissing(); // the same try, or one more
      const before = tries.mock.calls.length;
      const failed = vi.fn();
      handle.onSaveError(failed);
      for (let i = 0; i < 20; i++) t.insert(0, 'a');
      await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(20));
      expect(tries).toHaveBeenCalledTimes(before);
      expect(handle.saveFailed).toBe(true);
      spy.mockRestore();
      expect(await handle.saveMissing()).toBe(true);
      await handle.detach();
    });

    it('is tried at once when another edit is saved', async () => {
      const { id, handle, t } = await open([60_000]);
      vi.spyOn(updates(), 'add').mockRejectedValueOnce(full());
      t.insert(t.length, 'failed ');
      await untilFailed(handle);
      t.insert(t.length, 'later ');
      await vi.waitFor(async () => expect(await onDevice(id)).toBe('one two failed later '));
      await untilSaved(handle);
      await handle.detach();
    });

    describe("while letters still fit, but a paste doesn't", () => {
      const PASTE = 'p'.repeat(5000);
      /** Refuses large updates only; returns how often one was tried, and what makes room. */
      const nearlyFill = () => {
        const table = updates();
        const add = table.add.bind(table);
        const refused = vi.fn();
        const spy = vi.spyOn(table, 'add').mockImplementation(((row: UpdateRow) => {
          if (row.u.length < PASTE.length) return add(row);
          refused();
          return Promise.reject(full());
        }) as never);
        return {
          refused,
          makeRoom: () => {
            spy.mockRestore();
          },
        };
      };

      it('typing on starts one try, not one for each letter', async () => {
        const { id, handle, t } = await open([60_000]);
        const { refused, makeRoom } = nearlyFill();
        t.insert(t.length, PASTE);
        await untilFailed(handle);
        const rows = await updateRowsFor(id);
        for (let i = 1; i <= 10; i++) {
          t.insert(0, 'a');
          await vi.waitFor(async () => expect(await updateRowsFor(id)).toBe(rows + i));
          await wait();
        }
        // The paste itself, and one try.
        expect(refused).toHaveBeenCalledTimes(2);
        makeRoom();
        expect(await handle.saveMissing()).toBe(true);
        await handle.detach();
      });

      it("typing on doesn't put off the next try", async () => {
        const { handle, t } = await open([500, 60_000]);
        const { refused, makeRoom } = nearlyFill();
        t.insert(t.length, PASTE);
        await untilFailed(handle);
        t.insert(0, 'a');
        await vi.waitFor(() => expect(refused).toHaveBeenCalledTimes(2));
        await handle.saveMissing(); // the same try, or one more
        makeRoom();
        await vi.waitFor(() => expect(handle.saveFailed).toBe(false), { timeout: 3000 });
        await handle.detach();
      });
    });

    it("isn't over when an edit made during the try fails", async () => {
      const { id, handle, t } = await open([60_000]);
      const table = updates();
      const add = table.add.bind(table);
      const failed = vi.fn();
      handle.onSaveError(failed);
      vi.spyOn(table, 'add')
        .mockRejectedValueOnce(full())
        .mockImplementationOnce((row: UpdateRow) => {
          t.insert(t.length, 'more ');
          return add(row);
        })
        .mockRejectedValueOnce(full());
      t.insert(t.length, 'failed ');
      await untilFailed(handle);

      expect(await handle.saveMissing()).toBe(false);
      expect(failed).toHaveBeenCalledTimes(2);
      expect(await onDevice(id)).toBe('one two failed ');
      expect(await handle.saveMissing()).toBe(true);
      expect(await onDevice(id)).toBe('one two failed more ');
      await handle.detach();
    });

    it('tells of the first failure and of the save, not of the tries', async () => {
      const { handle, t } = await open([60_000]);
      const errors = vi.fn();
      handle.onSaveError(errors);
      const seen: boolean[] = [];
      const stop = handle.onSaveFailedChange(() => seen.push(handle.saveFailed));
      const spy = fill();
      t.insert(0, 'a');
      t.insert(0, 'b');
      await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(2));
      expect(await handle.saveMissing()).toBe(false);
      expect(errors).toHaveBeenCalledTimes(2);
      spy.mockRestore();
      expect(await handle.saveMissing()).toBe(true);
      expect(seen).toEqual([true, false]);

      stop();
      vi.spyOn(updates(), 'add').mockRejectedValueOnce(full());
      t.insert(0, 'c');
      await untilFailed(handle);
      expect(seen).toHaveLength(2);
      await handle.detach();
    });

    it('is saved once, though the content is attached twice', async () => {
      const { id, handle, t } = await open([60_000]);
      const second = attachPersistence(db, new Y.Doc(), id, { saveRetryMs: [60_000] });
      await second.whenSynced;
      vi.spyOn(updates(), 'add').mockRejectedValueOnce(full());
      const before = await updateRowsFor(id);
      t.insert(0, 'a');
      await untilFailed(handle);
      await untilFailed(second);
      expect(await Promise.all([handle.saveMissing(), second.saveMissing()])).toEqual([true, true]);
      expect(await updateRowsFor(id)).toBe(before + 1);
      await Promise.all([handle.detach(), second.detach()]);
    });

    it.each([
      ['a detach', (_id: string, handle: { detach(): Promise<void> }) => handle.detach()],
      ['a replacement', (id: string) => replaceContent(db, id, new Y.Doc())],
      ['a removal', (id: string) => clearPersistence(db, id)],
    ])('is not saved after %s', async (_name, end) => {
      const { id, handle, t } = await open();
      const spy = fill();
      t.insert(0, 'a');
      await untilFailed(handle);
      // One in progress may still finish.
      await handle.saveMissing();
      await end(id, handle);
      // Room only now: a try before the end may well save it.
      spy.mockRestore();
      const tries = vi.spyOn(updates(), 'add');
      const rows = await updateRowsFor(id);
      await handle.saveMissing();
      await wait();
      expect(tries).not.toHaveBeenCalled();
      expect(await updateRowsFor(id)).toBe(rows);
      await handle.detach();
    });

    it('is over once the content is removed from the device', async () => {
      const { id, handle, t } = await open([60_000]);
      const spy = fill();
      t.insert(0, 'a');
      await untilFailed(handle);
      const changed = vi.fn();
      handle.onSaveFailedChange(changed);
      await clearPersistence(db, id);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      expect(handle.saveFailed).toBe(false);
      spy.mockRestore();
    });

    it('is reported when the device has no room, and the content stays in the doc', async () => {
      const id = crypto.randomUUID();
      const doc = new Y.Doc();
      const handle = attachPersistence(db, doc, id);
      await handle.whenSynced;
      const errors: unknown[] = [];
      handle.onSaveError((error) => errors.push(error));
      expect(handle.saveFailed).toBe(false);
      const full = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      vi.spyOn(updates(), 'add').mockRejectedValue(full);

      doc.getText('t').insert(0, 'kept');
      await wait();

      expect(errors).toEqual([full]);
      expect(handle.saveFailed).toBe(true);
      // Editing goes on, and nothing is discarded.
      doc.getText('t').insert(4, ' going');
      expect(text(doc)).toBe('kept going');
      await handle.detach();
    });

    it('is reported when the database closes', async () => {
      const id = crypto.randomUUID();
      const doc = new Y.Doc();
      const handle = attachPersistence(db, doc, id);
      await handle.whenSynced;
      const failed = new Promise<unknown>((resolve) => handle.onSaveError(resolve));

      db.close();
      doc.getText('t').insert(0, 'kept');

      expect(await failed).toMatchObject({ name: 'DatabaseClosedError' });
      expect(handle.saveFailed).toBe(true);
      expect(text(doc)).toBe('kept');
      await handle.detach();
    });

    it("leaves the tab's other documents working", async () => {
      const failing = crypto.randomUUID();
      const other = crypto.randomUUID();
      const [failingDoc, otherDoc] = [new Y.Doc(), new Y.Doc()];
      const failingHandle = attachPersistence(db, failingDoc, failing);
      const otherHandle = attachPersistence(db, otherDoc, other);
      const otherTab = new TestDatabase(name);
      const tabDoc = new Y.Doc();
      const tabHandle = attachPersistence(otherTab, tabDoc, other);
      await Promise.all([failingHandle.whenSynced, otherHandle.whenSynced, tabHandle.whenSynced]);
      otherDoc.getText('t').insert(0, 'one');
      await vi.waitFor(() => expect(text(tabDoc)).toBe('one'));
      await failNextUpdate();
      const failed = new Promise<unknown>((resolve) => failingHandle.onSaveError(resolve));
      failingDoc.getText('t').insert(0, 'not saved');
      expect(await failed).toMatchObject({ name: 'ConstraintError' });

      otherDoc.getText('t').insert(3, ' two');
      await vi.waitFor(() => expect(text(tabDoc)).toBe('one two'));
      tabDoc.getText('t').insert(7, ' three');
      await vi.waitFor(() => expect(text(otherDoc)).toBe('one two three'));
      expect(otherHandle.saveFailed).toBe(false);
      await write(crypto.randomUUID(), 'opens');

      await Promise.all([failingHandle.detach(), otherHandle.detach(), tabHandle.detach()]);
      otherTab.close();
    });

    it('is not reported for a load that fails; whenSynced rejects instead', async () => {
      const id = crypto.randomUUID();
      db.close();
      const handle = attachPersistence(db, new Y.Doc(), id);
      const errors: unknown[] = [];
      handle.onSaveError((error) => errors.push(error));

      await expect(handle.whenSynced).rejects.toBeDefined();
      expect(errors).toEqual([]);
      expect(handle.saveFailed).toBe(false);
    });

    it('stops reporting once unsubscribed or detached', async () => {
      const id = crypto.randomUUID();
      const doc = new Y.Doc();
      const handle = attachPersistence(db, doc, id);
      await handle.whenSynced;
      const errors: unknown[] = [];
      const stop = handle.onSaveError((error) => errors.push(error));
      vi.spyOn(updates(), 'add').mockRejectedValue(new Error('disk'));

      stop();
      doc.getText('t').insert(0, 'a');
      await wait();
      expect(errors).toEqual([]);

      handle.onSaveError((error) => errors.push(error));
      await handle.detach();
      doc.getText('t').insert(0, 'b');
      await wait();
      expect(errors).toEqual([]);
    });
  });
});

describe('saveContent', () => {
  const docHolding = (value: string) => {
    const doc = new Y.Doc();
    doc.getText('t').insert(0, value);
    return doc;
  };

  it('stores content a later attach loads', async () => {
    const id = crypto.randomUUID();
    await saveContent(db, id, docHolding('hello'));
    expect(await read(id)).toBe('hello');
  });

  it('rolls back with a surrounding transaction', async () => {
    const id = crypto.randomUUID();
    await expect(
      db.transaction('rw', contentTables(db), async () => {
        await saveContent(db, id, docHolding('hello'));
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await db.contents.get(id)).toBeUndefined();
    expect(await updateRowsFor(id)).toBe(0);
  });

  it("rejects, and stores nothing, when the content can't be written", async () => {
    await write(crypto.randomUUID(), 'saved before');
    const id = crypto.randomUUID();
    await failNextUpdate();
    const saving = db.transaction('rw', contentTables(db), () =>
      saveContent(db, id, docHolding('copy')),
    );
    await expect(saving).rejects.toMatchObject({ name: 'ConstraintError' });
    expect(await db.contents.get(id)).toBeUndefined();
  });

  it('rejects keys that are not a document’s', async () => {
    await expect(saveContent(db, 'not-a-uuid', docHolding('x'))).rejects.toThrow(/key/);
    expect(await db.contents.count()).toBe(0);
  });
});

describe('upload records', () => {
  /** A doc saving under `key`, left attached. */
  const open = async (key: string) => {
    const doc = new Y.Doc();
    const handle = attachPersistence(db, doc, key);
    await handle.whenSynced;
    return { doc, handle };
  };

  /** Makes `edit` and waits for the row it saves under `key`. */
  const saved = async (key: string, edit: () => void) => {
    const before = await updateRowsFor(key);
    edit();
    await vi.waitFor(async () => expect(await updateRowsFor(key)).toBeGreaterThan(before));
  };

  const insert = (key: string, doc: Y.Doc, value: string) =>
    saved(key, () => doc.getText('t').insert(0, value));

  /** The snapshot of a server that has everything stored under `key`. */
  const everything = async (key: string) => {
    const { doc, handle } = await open(key);
    const snapshot = Y.snapshot(doc);
    await handle.detach();
    return snapshot;
  };

  const rowNumbers = async (key: string) =>
    (await updates().where('k').equals(key).primaryKeys()).sort((a, b) => a - b);

  const entry = (documentId: string, kind: 'content' | 'comments' = 'content') => ({
    documentId,
    kind,
    last: expect.any(Number) as number,
  });

  it('content is waiting until the server has it', async () => {
    const id = crypto.randomUUID();
    await write(id, 'hello');
    expect(await waitingContent(db)).toEqual([entry(id)]);
    expect((await waitingContent(db))[0]?.last).toBe((await rowNumbers(id)).at(-1));

    await markUploaded(db, id, await everything(id));

    expect(await waitingContent(db)).toEqual([]);
  });

  // Written straight to the tables: these are about which rows are read, not how they got there.
  const keyAt = (n: number) =>
    `00000000-0000-4000-8000-${Math.floor(n / 2)
      .toString(16)
      .padStart(12, '0')}${n % 2 === 0 ? '' : ':comments'}`;
  const u = new Uint8Array([0, 0]);
  const store = async (key: string, rows: { received?: 1 }[], recorded: number | null) => {
    await db.contents.add({ key });
    const numbers: number[] = [];
    for (const row of rows) {
      numbers.push(
        await db.table<object, number>('$contents.doc_updates').add({ k: key, u, ...row }),
      );
    }
    const through = recorded === null ? undefined : numbers[recorded];
    if (through !== undefined) await db.contentUploads.add({ key, through });
  };

  it('reading what is waiting takes no more requests with more documents', async () => {
    const requests = [];
    for (const upTo of [6, 60]) {
      for (let n = await db.contents.count(); n < upTo; n += 1) await store(keyAt(n), [{}], 0);
      if (upTo === 6) await store(keyAt(1000), [{}, {}], 0);
      requests.push(await countRequests(() => waitingContent(db)));
    }
    expect(requests[1]).toBe(requests[0]);
  });

  it('finds what is waiting whatever is stored beside it', async () => {
    const states = [
      { rows: [], recorded: null, waits: false },
      { rows: [{}], recorded: null, waits: true },
      { rows: [{}], recorded: 0, waits: false },
      { rows: [{}, {}], recorded: 1, waits: false },
      { rows: [{}, {}], recorded: 0, waits: true },
      { rows: [{}, { received: 1 as const }], recorded: 0, waits: false },
      // Merged since: the row its record names is gone.
      { rows: [{}, {}], recorded: 0, waits: true, merged: true },
    ];
    // Every state between every two others.
    const all = states.flatMap((a) => states.flatMap((b) => states.flatMap((c) => [a, b, c])));
    await db.transaction('rw', contentTables(db), async () => {
      for (const [n, { rows, recorded, merged }] of all.entries()) {
        await store(keyAt(n), rows, recorded);
        const { through } = (merged && (await db.contentUploads.get(keyAt(n)))) || {};
        if (through !== undefined) await updates().delete(through);
      }
    });

    const found = (await waitingContent(db)).map(({ documentId, kind }) =>
      kind === 'comments' ? `${documentId}:comments` : documentId,
    );

    expect(found).toEqual(all.flatMap(({ waits }, n) => (waits ? [keyAt(n)] : [])));
  });

  it('comments are their own entry', async () => {
    const id = crypto.randomUUID();
    await write(id, 'content');
    await write(`${id}:comments`, 'comments');
    expect(await waitingContent(db)).toEqual([entry(id), entry(id, 'comments')]);

    await markUploaded(db, id, await everything(id));
    expect(await waitingContent(db)).toEqual([entry(id, 'comments')]);

    await markUploaded(db, `${id}:comments`, await everything(`${id}:comments`));
    expect(await waitingContent(db)).toEqual([]);
  });

  it('an edit the snapshot lacks stays waiting', async () => {
    const id = crypto.randomUUID();
    const { doc } = await open(id);
    await insert(id, doc, 'sent');
    const onServer = Y.snapshot(doc);
    await insert(id, doc, 'not sent');

    await markUploaded(db, id, onServer);
    expect(await waitingContent(db)).toEqual([entry(id)]);

    await markUploaded(db, id, Y.snapshot(doc));
    expect(await waitingContent(db)).toEqual([]);
  });

  it('a deletion counts as a change', async () => {
    const id = crypto.randomUUID();
    const { doc } = await open(id);
    await insert(id, doc, 'sent');
    const onServer = Y.snapshot(doc);
    await saved(id, () => doc.getText('t').delete(0, 1));

    await markUploaded(db, id, onServer);
    expect(await waitingContent(db)).toEqual([entry(id)]);

    await markUploaded(db, id, Y.snapshot(doc));
    expect(await waitingContent(db)).toEqual([]);
  });

  it('an edit saved by another tab stays waiting', async () => {
    const id = crypto.randomUUID();
    const { doc } = await open(id);
    await insert(id, doc, 'mine');
    const onServer = Y.snapshot(doc);

    const otherTab = new TestDatabase(name);
    try {
      const other = new Y.Doc();
      const handle = attachPersistence(otherTab, other, id);
      await handle.whenSynced;
      await saved(id, () => other.getText('other').insert(0, 'theirs'));
      await handle.detach();
    } finally {
      otherTab.close();
    }

    await markUploaded(db, id, onServer);

    expect(await waitingContent(db)).toEqual([entry(id)]);
  });

  it('it stops at the first row the server lacks', async () => {
    const id = crypto.randomUUID();
    const { doc } = await open(id);
    const sent: Uint8Array[] = [];
    doc.on('update', (update: Uint8Array) => sent.push(update));
    await insert(id, doc, 'first');
    // An edit from another client, in its own type so that 'third' doesn't depend on it.
    const other = new Y.Doc();
    other.getText('other').insert(0, 'second');
    await saved(id, () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other)));
    await insert(id, doc, 'third');
    const rows = await rowNumbers(id);
    expect(rows).toHaveLength(3);

    const server = new Y.Doc();
    for (const update of [sent[0], sent[2]]) Y.applyUpdate(server, update ?? new Uint8Array());
    expect(text(server)).toBe('thirdfirst');
    await markUploaded(db, id, Y.snapshot(server));

    expect(await db.contentUploads.get(id)).toEqual({ key: id, through: rows[0] });
    expect(await waitingContent(db)).toEqual([entry(id)]);
  });

  it('an older answer never moves the record back', async () => {
    const id = crypto.randomUUID();
    const { doc } = await open(id);
    await insert(id, doc, 'first');
    const older = Y.snapshot(doc);
    await insert(id, doc, 'second');
    await markUploaded(db, id, Y.snapshot(doc));
    const record = await db.contentUploads.get(id);
    expect(record).toBeDefined();

    await markUploaded(db, id, older);
    await markUploaded(db, id, Y.snapshot(new Y.Doc()));

    expect(await db.contentUploads.get(id)).toEqual(record);
    expect(await waitingContent(db)).toEqual([]);
  });

  describe('compression keeps what is waiting', () => {
    /** Three saved edits, with the snapshots after the first and after all of them. */
    const threeEdits = async () => {
      const id = crypto.randomUUID();
      const { doc, handle } = await open(id);
      await insert(id, doc, 'first');
      const afterFirst = Y.snapshot(doc);
      await insert(id, doc, 'second');
      await insert(id, doc, 'third');
      await handle.detach();
      return { id, afterFirst, all: Y.snapshot(doc) };
    };

    const compress = async (id: string) => {
      expect(await updateRowsFor(id)).toBe(3);
      await compressYDocs(db);
      expect(await updateRowsFor(id)).toBe(1);
    };

    it('with everything uploaded', async () => {
      const { id, all } = await threeEdits();
      await markUploaded(db, id, all);

      await compress(id);

      expect(await waitingContent(db)).toEqual([]);
    });

    it('with some uploaded', async () => {
      const { id, afterFirst, all } = await threeEdits();
      await markUploaded(db, id, afterFirst);

      await compress(id);

      expect(await waitingContent(db)).toEqual([entry(id)]);
      // The merged row holds more than the server has.
      await markUploaded(db, id, afterFirst);
      expect(await waitingContent(db)).toEqual([entry(id)]);
      await markUploaded(db, id, all);
      expect(await waitingContent(db)).toEqual([]);
    });

    it('with none uploaded', async () => {
      const { id, all } = await threeEdits();

      await compress(id);

      expect(await waitingContent(db)).toEqual([entry(id)]);
      await markUploaded(db, id, all);
      expect(await waitingContent(db)).toEqual([]);
    });
  });

  describe('received from the server', () => {
    const SERVER = Symbol('server');

    const openLive = async (key: string, database = db) => {
      const doc = new Y.Doc();
      const handle = attachPersistence(database, doc, key, {
        isFromServer: (origin) => origin === SERVER,
      });
      await handle.whenSynced;
      return { doc, handle };
    };

    /** The update that someone else, who has all of `doc`, makes with `edit`. */
    const editElsewhere = (doc: Y.Doc, edit: (theirs: Y.Doc) => void) => {
      const theirs = new Y.Doc();
      Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
      const before = Y.encodeStateVector(theirs);
      edit(theirs);
      return Y.encodeStateAsUpdate(theirs, before);
    };

    const receive = (key: string, doc: Y.Doc, value: string) =>
      saved(key, () => {
        Y.applyUpdate(
          doc,
          editElsewhere(doc, (theirs) => theirs.getText('t').insert(0, value)),
          SERVER,
        );
      });

    const through = async (key: string) => (await db.contentUploads.get(key))?.through ?? 0;

    it('a change received from the server is not waiting', async () => {
      const id = crypto.randomUUID();
      const { doc } = await openLive(id);
      await receive(id, doc, 'theirs');

      expect(await waitingContent(db)).toEqual([]);
      expect(await read(id)).toBe('theirs');
    });

    it("the user's own edit is waiting among received ones", async () => {
      const id = crypto.randomUUID();
      const { doc } = await openLive(id);
      await receive(id, doc, 'a');
      await insert(id, doc, 'mine');
      const own = (await rowNumbers(id)).at(-1);
      await receive(id, doc, 'b');

      expect(await waitingContent(db)).toEqual([{ documentId: id, kind: 'content', last: own }]);
    });

    it('marking passes received rows and stops at an own edit the server lacks', async () => {
      const id = crypto.randomUUID();
      const { doc } = await openLive(id);
      await receive(id, doc, 'a');
      await insert(id, doc, 'mine');
      const onServer = Y.snapshot(doc);
      await receive(id, doc, 'b');
      await insert(id, doc, 'mine too');
      const rows = await rowNumbers(id);
      expect(rows).toHaveLength(4);

      await markUploaded(db, id, onServer);

      expect(await through(id)).toBe(rows[2]);
      expect(await waitingContent(db)).toEqual([entry(id)]);
    });

    it('settling passes received rows only', async () => {
      const id = crypto.randomUUID();
      const { doc } = await openLive(id);
      await receive(id, doc, 'a');
      await receive(id, doc, 'b');
      const settled = (await rowNumbers(id)).at(-1);
      expect(await settleReceived(db, id)).toBe(false);
      expect(await through(id)).toBe(settled);

      await insert(id, doc, 'mine');
      await receive(id, doc, 'c');
      expect(await settleReceived(db, id)).toBe(true);
      expect(await through(id)).toBe(settled);
    });

    it('settling a cleared document writes nothing', async () => {
      const id = crypto.randomUUID();
      const { doc, handle } = await openLive(id);
      await receive(id, doc, 'a');
      await handle.detach();
      await clearPersistence(db, id);

      expect(await settleReceived(db, id)).toBe(false);
      expect(await db.contentUploads.count()).toBe(0);
    });

    /** A document with three received rows, closed. */
    const threeReceived = async () => {
      const id = crypto.randomUUID();
      const { doc, handle } = await openLive(id);
      for (const value of ['a', 'b', 'c']) await receive(id, doc, value);
      await handle.detach();
      return id;
    };

    it('merged rows count as waiting until the server has them', async () => {
      const id = await threeReceived();

      await compressYDocs(db);
      expect(await updateRowsFor(id)).toBe(1);

      expect(await waitingContent(db)).toEqual([entry(id)]);
      await markUploaded(db, id, await everything(id));
      expect(await waitingContent(db)).toEqual([]);
    });

    it("merged rows that were already passed don't wait", async () => {
      const id = await threeReceived();
      await settleReceived(db, id);

      await compressYDocs(db);
      expect(await updateRowsFor(id)).toBe(1);

      expect(await waitingContent(db)).toEqual([]);
    });

    it("a received change that completes an own edit doesn't hide it", async () => {
      const id = crypto.randomUUID();
      const author = new Y.Doc();
      const made: { v1: Uint8Array; v2: Uint8Array }[] = [];
      author.on('updateV2', (v2: Uint8Array) =>
        made.push({ v1: Y.convertUpdateFormatV2ToV1(v2), v2 }),
      );
      author.getText('t').insert(0, 'first');
      author.getText('t').insert(5, ' second');
      const [first, second] = made;
      if (!first || !second) throw new Error('No updates');
      // The first edit failed to save, so only the one that builds on it is on the device.
      await db.contents.add({ key: id });
      await db.table('$contents.doc_updates').add({ k: id, u: second.v2, f: 1 });
      const own = (await rowNumbers(id)).at(-1);
      const { doc } = await openLive(id);
      expect(text(doc)).toBe('');

      await saved(id, () => Y.applyUpdate(doc, first.v1, SERVER));

      expect(text(doc)).toBe('first second');
      expect(await waitingContent(db)).toEqual([{ documentId: id, kind: 'content', last: own }]);
    });

    it('a second attach that detaches leaves the first one marking', async () => {
      const id = crypto.randomUUID();
      const { doc } = await openLive(id);
      const second = await openLive(id);
      await second.handle.detach();

      await receive(id, doc, 'theirs');

      expect(await waitingContent(db)).toEqual([]);
    });

    it("another tab with the document open doesn't make it wait", async () => {
      const id = crypto.randomUUID();
      const { doc } = await openLive(id);
      const otherTab = new TestDatabase(name);
      try {
        const other = await openLive(id, otherTab);
        const update = editElsewhere(doc, (theirs) => theirs.getText('t').insert(0, 'theirs'));
        await saved(id, () => {
          Y.applyUpdate(doc, update, SERVER);
          Y.applyUpdate(other.doc, update, SERVER);
        });
        await vi.waitFor(async () => expect(await updateRowsFor(id)).toBe(2));

        expect(await waitingContent(db)).toEqual([]);
        expect(await waitingContent(otherTab)).toEqual([]);
        await other.handle.detach();
      } finally {
        otherTab.close();
      }
    });
  });

  it('a copy is waiting', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    doc.getText('t').insert(0, 'copied');

    await saveContent(db, id, doc);

    expect(await waitingContent(db)).toEqual([entry(id)]);
  });

  it('an empty document is not waiting', async () => {
    const id = crypto.randomUUID();
    await open(id);
    // Nothing to wait for: the point is that no row appears, so give a wrong one time to.
    await wait();

    expect(await db.contents.get(id)).toBeDefined();
    expect(await waitingContent(db)).toEqual([]);
  });

  describe.each([
    ['clearPersistence', (id: string) => clearPersistence(db, id)],
    ['clearAllPersistence', () => clearAllPersistence(db)],
  ])('%s', (_, clear) => {
    const uploaded = async () => {
      const id = crypto.randomUUID();
      for (const key of [id, `${id}:comments`]) {
        await write(key, 'sent');
        await markUploaded(db, key, await everything(key));
      }
      expect(await db.contentUploads.count()).toBe(2);
      return id;
    };

    it('removes the upload records', async () => {
      const id = await uploaded();
      await clear(id);
      expect(await db.contentUploads.count()).toBe(0);
    });

    it('keeps them when a surrounding transaction aborts', async () => {
      const id = await uploaded();

      await expect(
        db.transaction('rw', contentTables(db), async () => {
          await clear(id);
          throw new Error('abort');
        }),
      ).rejects.toThrow('abort');

      expect(await db.contentUploads.count()).toBe(2);
    });
  });

  it('marking writes nothing for rows left without their content', async () => {
    const id = crypto.randomUUID();
    const doc = new Y.Doc();
    doc.getText('t').insert(0, 'left over');
    // As an edit saved just after a clear leaves it, until it is removed.
    await db.table('$contents.doc_updates').add({ k: id, u: Y.encodeStateAsUpdateV2(doc) });

    await markUploaded(db, id, Y.snapshot(doc));

    expect(await updateRowsFor(id)).toBe(1);
    expect(await db.contentUploads.count()).toBe(0);
  });

  it('marking after a clear writes nothing', async () => {
    const id = crypto.randomUUID();
    await write(id, 'gone');
    const onServer = await everything(id);
    await clearPersistence(db, id);

    await markUploaded(db, id, onServer);

    expect(await db.contentUploads.count()).toBe(0);
  });
});

describe('the base', () => {
  const stateOf = (value: string) => {
    const doc = new Y.Doc();
    doc.getText('t').insert(0, value);
    return Y.encodeStateAsUpdate(doc);
  };
  const first = stateOf('first');
  const second = stateOf('second');

  /** A document with content, and `first` as its base. */
  const withBase = async () => {
    const id = crypto.randomUUID();
    await write(id, 'hello');
    await saveBase(db, id, first, 0);
    expect((await db.contentBases.get(id))?.state).toEqual(first);
    return id;
  };

  it('is kept as it was given', async () => {
    const id = await withBase();
    expect(await db.contentBases.toArray()).toEqual([{ key: id, state: first }]);
  });

  it('keeps the first one', async () => {
    const id = await withBase();
    await saveBase(db, id, second, 0);
    expect((await db.contentBases.get(id))?.state).toEqual(first);
  });

  it('can be saved again once removed', async () => {
    const id = await withBase();
    await removeBase(db, id);
    expect(await db.contentBases.count()).toBe(0);
    await saveBase(db, id, second, 0);
    expect((await db.contentBases.get(id))?.state).toEqual(second);
  });

  it('is not saved for content that is gone', async () => {
    const id = crypto.randomUUID();
    await write(id, 'hello');
    await clearPersistence(db, id);
    await saveBase(db, id, first, 0);
    expect(await db.contentBases.count()).toBe(0);
  });

  it('is not saved for content that was replaced since', async () => {
    const id = crypto.randomUUID();
    await write(id, 'hello');
    await replaceContent(db, id, new Y.Doc());
    await saveBase(db, id, first, 0);
    expect(await db.contentBases.count()).toBe(0);
    await saveBase(db, id, second, 1);
    expect((await db.contentBases.get(id))?.state).toEqual(second);
  });

  it('goes when the content is replaced', async () => {
    const id = await withBase();
    await replaceContent(db, id, new Y.Doc());
    expect(await db.contentBases.count()).toBe(0);
  });

  it('goes with its document, and no other', async () => {
    const id = await withBase();
    const other = await withBase();
    await clearPersistence(db, id);
    expect(await db.contentBases.toCollection().primaryKeys()).toEqual([other]);
  });

  it('comes back when the transaction that cleared it fails', async () => {
    const id = await withBase();
    await expect(
      db.transaction('rw', contentTables(db), async () => {
        await clearPersistence(db, id);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await db.contentBases.count()).toBe(1);
  });

  it('goes with everything on sign-out', async () => {
    await withBase();
    await clearAllPersistence(db);
    expect(await db.contentBases.count()).toBe(0);
  });
});

describe('replacing', () => {
  let id: string;
  let server: Y.Doc;

  beforeEach(async () => {
    id = crypto.randomUUID();
    server = new Y.Doc();
    server.getText('t').insert(0, 'server');
    await write(id, 'refused');
  });

  /** A doc attached to the document. `textsThen` has its text each time it heard of a replacement. */
  const open = async (database = db) => {
    const doc = new Y.Doc();
    const handle = attachPersistence(database, doc, id);
    const textsThen: string[] = [];
    const replaced = vi.fn(() => void textsThen.push(text(doc)));
    handle.onReplaced(replaced);
    await handle.whenSynced;
    return { doc, handle, replaced, textsThen };
  };

  /** Until the test ends, nothing open in `db` hears of a replacement. */
  const keepFromHearing = () => {
    vi.spyOn(db.contents, 'get').mockReturnValue(new Promise(() => undefined) as never);
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Makes `edit`, which saves once, and resolves what became of the save. */
  const saveOf = async (edit: () => void): Promise<unknown> => {
    const add = vi.spyOn(updates(), 'add');
    edit();
    expect(add).toHaveBeenCalledTimes(1);
    const save = add.mock.results[0]?.value as Promise<unknown>;
    add.mockRestore();
    return save.then(
      () => 'saved',
      (error: unknown) => error,
    );
  };
  const refused = expect.objectContaining({ name: 'ReplacedError' }) as unknown;

  const marker = () => db.table<object, string>('$contents.doc_updates').get(`replaced:${id}`);

  const heard = (replaced: () => void) =>
    vi.waitFor(() => expect(replaced).toHaveBeenCalledTimes(1));

  const inAnotherTab = async (work: (otherTab: TestDatabase) => Promise<void>) => {
    const otherTab = new TestDatabase(name);
    try {
      await work(otherTab);
    } finally {
      otherTab.close();
    }
  };

  describe("another tab's edits, when the check on them can't read", () => {
    /** Fails the next `times` reads of the content's row. The watch on it has read already. */
    const failReads = (times: number) => {
      const get = db.contents.get.bind(db.contents) as (key: string) => Promise<unknown>;
      let left = times;
      return vi
        .spyOn(db.contents, 'get')
        .mockImplementation(((key: string) =>
          left-- > 0 ? Promise.reject(new Error('disk')) : get(key)) as never);
    };

    it('arrive by themselves, once a read works', async () => {
      const { doc } = await open();
      await inAnotherTab(async (otherTab) => {
        const other = await open(otherTab);
        const reads = failReads(2);
        other.doc.getText('t').insert(0, 'new ');
        await vi.waitFor(() => expect(text(doc)).toBe('new refused'), { timeout: 5000 });
        expect(reads.mock.calls.length).toBeGreaterThanOrEqual(3);
      });
    });

    it('stay in order, and arrive once', async () => {
      const { doc } = await open();
      await inAnotherTab(async (otherTab) => {
        const other = await open(otherTab);
        const reads = failReads(2);
        const received = vi.fn();
        doc.on('update', received);
        other.doc.getText('t').insert(0, 'a');
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
        other.doc.getText('t').insert(1, 'b');
        await vi.waitFor(() => expect(text(doc)).toBe('abrefused'), { timeout: 5000 });
        expect(received).toHaveBeenCalledTimes(2);
      });
    });

    it("don't wait for the next try when a new edit comes", async () => {
      const { doc } = await open();
      await inAnotherTab(async (otherTab) => {
        const other = await open(otherTab);
        // The next try never comes.
        const timeout = globalThis.setTimeout;
        vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
          ms === 1000 ? undefined : timeout(run, ms)) as never);
        const reads = failReads(1);
        other.doc.getText('t').insert(0, 'a');
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
        other.doc.getText('t').insert(1, 'b');
        await vi.waitFor(() => expect(text(doc)).toBe('abrefused'), { timeout: 5000 });
      });
    });

    it('are not read for once the doc has detached', async () => {
      const { handle } = await open();
      await inAnotherTab(async (otherTab) => {
        const other = await open(otherTab);
        const reads = failReads(Infinity);
        other.doc.getText('t').insert(0, 'new ');
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
        await handle.detach();
        // Nothing to wait for: the point is that no read follows, and the next was due after 1 s.
        await wait(1200);
        expect(reads).toHaveBeenCalledTimes(1);
      });
    });
  });

  it('replaces the content and leaves the comments', async () => {
    await write(`${id}:comments`, 'comments');

    await replaceContent(db, id, server);

    expect(await read(id)).toBe('server');
    expect(await read(`${id}:comments`)).toBe('comments');
  });

  it('the replacement is not waiting', async () => {
    expect((await contentStamp(db, id)).lastOwn).toBe((await waitingContent(db))[0]?.last);

    await replaceContent(db, id, server);

    expect(await waitingContent(db)).toEqual([]);
    expect(await contentStamp(db, id)).toEqual({ replacement: 1, lastOwn: 0 });
  });

  describe('storedContent', () => {
    /** What it reads: the text, and the stamp. */
    const readStored = async () => {
      const { update, ...stamp } = await storedContent(db, id);
      const doc = new Y.Doc();
      if (update !== null) Y.applyUpdate(doc, update);
      return { text: text(doc), stamp };
    };

    it('gives every saved edit, with the stamp', async () => {
      await write(id, 'not ');
      await write(`${id}:comments`, 'a comment');

      expect(await updateRowsFor(id)).toBe(2);
      expect(await readStored()).toEqual({
        text: 'not refused',
        stamp: await contentStamp(db, id),
      });
    });

    it('gives the same text after a compression', async () => {
      await write(id, 'not ');
      await compressYDocs(db);

      expect(await updateRowsFor(id)).toBe(1);
      expect(await readStored()).toEqual({
        text: 'not refused',
        stamp: await contentStamp(db, id),
      });
    });

    it('gives only the replacement after one, and what is saved since', async () => {
      await replaceContent(db, id, server);
      expect(await readStored()).toEqual({
        text: 'server',
        stamp: { replacement: 1, lastOwn: 0 },
      });

      await write(id, 'new ');
      expect(await readStored()).toEqual({
        text: 'new server',
        stamp: await contentStamp(db, id),
      });
    });

    it('gives nothing where nothing is stored', async () => {
      expect(await storedContent(db, crypto.randomUUID())).toEqual({
        replacement: 0,
        lastOwn: 0,
        update: null,
      });
    });
  });

  it('counts up', async () => {
    await replaceContent(db, id, server);
    await replaceContent(db, id, server);

    expect((await contentStamp(db, id)).replacement).toBe(2);
    const { handle } = await open();
    expect(handle.replacement).toBe(2);
  });

  it('with an empty doc leaves nothing, and is a replacement like any other', async () => {
    const { replaced, textsThen } = await open();

    await replaceContent(db, id, new Y.Doc());
    await heard(replaced);

    expect(textsThen).toEqual(['refused']);
    expect(await read(id)).toBe('');
    expect(await waitingContent(db)).toEqual([]);
    expect(await contentStamp(db, id)).toEqual({ replacement: 1, lastOwn: 0 });
    // What is written next is all there is.
    await write(id, 'new');
    expect(await read(id)).toBe('new');
  });

  it('rolls back with a surrounding transaction', async () => {
    await expect(
      db.transaction('rw', contentTables(db), async () => {
        await replaceContent(db, id, server);
        expect((await contentStamp(db, id)).replacement).toBe(1);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');

    expect(await read(id)).toBe('refused');
    expect((await contentStamp(db, id)).replacement).toBe(0);
  });

  it('rejects keys that are not a document’s', async () => {
    await expect(replaceContent(db, 'not-a-uuid', server)).rejects.toThrow(/key/);
  });

  it('an open doc in this tab hears of it and saves nothing more', async () => {
    const { doc, replaced, textsThen } = await open();

    await replaceContent(db, id, server);
    await heard(replaced);
    expect(textsThen).toEqual(['refused']);
    doc.getText('t').insert(0, 'late ');
    // Nothing to wait for: the point is that nothing is saved, so give a wrong save time to.
    await wait();

    expect(replaced).toHaveBeenCalledTimes(1);
    expect(text(doc)).toBe('late refused');
    expect(await updateRowsFor(id)).toBe(1);
    expect(await read(id)).toBe('server');
  });

  it('an open doc in another tab does too', async () => {
    const { doc, replaced, textsThen } = await open();

    await inAnotherTab(async (otherTab) => {
      await replaceContent(otherTab, id, server);
      await heard(replaced);
      expect(textsThen).toEqual(['refused']);
      doc.getText('t').insert(0, 'late ');
      // As above.
      await wait();

      expect(replaced).toHaveBeenCalledTimes(1);
      expect(text(doc)).toBe('late refused');
      expect(await updateRowsFor(id)).toBe(1);
      expect(await read(id)).toBe('server');
    });
  });

  it('an edit made before it was heard of is never stored', async () => {
    const { doc, handle, replaced, textsThen } = await open();
    const failed = vi.fn();
    handle.onSaveError(failed);

    await inAnotherTab(async (otherTab) => {
      await replaceContent(otherTab, id, server);
      expect(replaced).not.toHaveBeenCalled();
      const save = await saveOf(() => doc.getText('t').insert(0, 'late '));

      expect(save).toEqual(refused);
      expect(await updateRowsFor(id)).toBe(1);
      await heard(replaced);
      expect(textsThen).toEqual(['late refused']);
      expect(await read(id)).toBe('server');
      expect(await waitingContent(db)).toEqual([]);
      // The content was replaced: that isn't a device that can't save.
      expect(failed).not.toHaveBeenCalled();
      expect(handle.saveFailed).toBe(false);
    });
  });

  it('a doc that never hears of it can store nothing, whatever comes after', async () => {
    const old = await open();
    const failed = vi.fn();
    old.handle.onSaveError(failed);

    await inAnotherTab(async (otherTab) => {
      keepFromHearing();
      await replaceContent(otherTab, id, server);
      const reopened = await open(otherTab);

      const save = await saveOf(() => old.doc.getText('t').insert(0, 'late '));
      expect(save).toEqual(refused);
      expect(old.replaced).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
      expect(old.handle.saveFailed).toBe(false);

      // An edit after it, so there are rows to merge, and the late one had its chance to show.
      reopened.doc.getText('t').insert(0, 'new ');
      await vi.waitFor(async () => expect(await updateRowsFor(id)).toBe(2));
      await compressYDocs(otherTab);
      expect(await updateRowsFor(id)).toBe(1);

      expect(text(reopened.doc)).toBe('new server');
      expect(text((await open(otherTab)).doc)).toBe('new server');
      // Nor does the old doc get what is stored now.
      expect(text(old.doc)).toBe('late refused');
    });
  });

  /**
   * Holds back what `db` reads of the content's row, so that a test decides which of its two
   * readers hears of a replacement first: the watch, or the check on what was loaded.
   */
  const holdReads = () => {
    const get = db.contents.get.bind(db.contents) as (key: string) => Promise<unknown>;
    const held: (() => void)[] = [];
    vi.spyOn(db.contents, 'get').mockImplementation(
      ((key: string) => new Promise((resolve) => held.push(() => resolve(get(key))))) as never,
    );
    return {
      bothHeld: () => vi.waitFor(() => expect(held).toHaveLength(2)),
      release: async (which: number) => {
        held[which]?.();
        // Nothing to wait for: the point is that the doc doesn't change.
        await wait();
      },
    };
  };

  describe.each([
    ['one reader hears first', 0],
    ['the other reader hears first', 1],
  ])('whichever reader hears first: %s', (_, first) => {
    it('an open doc never gets the replacement', async () => {
      const { doc, replaced, textsThen } = await open();
      const reads = holdReads();

      await inAnotherTab(async (otherTab) => {
        await replaceContent(otherTab, id, server);
        await reads.bothHeld();
        await reads.release(first);
        expect(text(doc)).toBe('refused');
        await reads.release(1 - first);

        await heard(replaced);
        expect(textsThen).toEqual(['refused']);
        expect(text(doc)).toBe('refused');
      });
    });

    it('nor does one that was still loading', async () => {
      await inAnotherTab(async (otherTab) => {
        const transaction = db.transaction.bind(db) as (...args: unknown[]) => Promise<unknown>;
        let reads: ReturnType<typeof holdReads> | undefined;
        vi.spyOn(db, 'transaction').mockImplementationOnce((async (...args: unknown[]) => {
          const row = await transaction(...args);
          await replaceContent(otherTab, id, server);
          reads = holdReads();
          return row;
        }) as never);
        const doc = new Y.Doc();
        const handle = attachPersistence(db, doc, id);
        const replaced = vi.fn();
        handle.onReplaced(replaced);

        await vi.waitFor(() => expect(reads).toBeDefined());
        await reads?.bothHeld();
        await reads?.release(first);
        expect(text(doc)).toBe('');
        await reads?.release(1 - first);

        await expect(handle.whenSynced).rejects.toThrow('Content was replaced');
        expect(replaced).toHaveBeenCalledTimes(1);
        expect(text(doc)).toBe('');
        expect(handle.replacement).toBe(0);
      });
    });
  });

  it('edits in another tab still arrive, before and after a replacement', async () => {
    await inAnotherTab(async (otherTab) => {
      const arrive = async (before: string) => {
        const [here, there] = [await open(), await open(otherTab)];
        for (const letter of ['c', 'b', 'a']) there.doc.getText('t').insert(0, letter);
        await vi.waitFor(() => expect(text(here.doc)).toBe(`abc${before}`));
        await there.handle.detach();
        await here.handle.detach();
      };
      await arrive('refused');
      await replaceContent(db, id, server);
      await arrive('server');
    });
  });

  it.each([
    ['clearPersistence', () => clearPersistence(db, id)],
    ['clearAllPersistence', () => clearAllPersistence(db)],
  ])('%s leaves nothing of a replacement', async (_, clear) => {
    await write(`${id}:comments`, 'comments');
    await replaceContent(db, id, server);
    await replaceContent(db, `${id}:comments`, server);
    expect(await marker()).toBeDefined();

    await clear();

    expect(await updates().count()).toBe(0);
    // And saving starts over.
    await write(id, 'again');
    expect(await read(id)).toBe('again');
  });

  it('reopened in the same tab at once, only the replacement shows', async () => {
    const old = await open();

    await replaceContent(db, id, server);
    const reopened = await open();

    expect(text(reopened.doc)).toBe('server');
    await heard(old.replaced);
    await old.handle.detach();
    // Nothing to wait for: the point is that nothing changes.
    await wait();
    expect(text(reopened.doc)).toBe('server');
    expect(reopened.replaced).not.toHaveBeenCalled();
  });

  it("a doc attached after a replacement isn't told of it", async () => {
    await replaceContent(db, id, server);
    const { doc, handle, replaced } = await open();

    doc.getText('t').insert(0, 'new ');
    await vi.waitFor(async () => expect(await updateRowsFor(id)).toBe(2));
    // Nothing to wait for: the point is that it isn't called.
    await wait();

    expect(replaced).not.toHaveBeenCalled();
    await handle.detach();
    expect(await read(id)).toBe('new server');
  });

  describe('while a compression is halfway', () => {
    /**
     * Compresses in another tab, which has no document open, and runs `meanwhile` here once it
     * has read the rows and before it merges them.
     */
    const compressDuring = async (otherTab: TestDatabase, meanwhile: () => Promise<void>) => {
      const transaction = otherTab.transaction.bind(otherTab) as (...args: unknown[]) => unknown;
      let calls = 0;
      const spy = vi.spyOn(otherTab, 'transaction').mockImplementation(((...args: unknown[]) => {
        calls += 1;
        // The first notes that a compression runs; the second merges the document's rows.
        return calls === 2 ? meanwhile().then(() => transaction(...args)) : transaction(...args);
      }) as never);
      try {
        await compressYDocs(otherTab);
      } finally {
        spy.mockRestore();
        expect(calls).toBeGreaterThanOrEqual(2);
      }
    };

    const stale = /old rows/;

    it('a replacement stays as it is, and later compressions work', async () => {
      await write(id, 'also ');
      expect(await updateRowsFor(id)).toBe(2);

      await inAnotherTab(async (otherTab) => {
        const compressing = compressDuring(otherTab, () => replaceContent(db, id, server));
        await expect(compressing).rejects.toThrow(stale);

        expect(await read(id)).toBe('server');
        expect(await waitingContent(db)).toEqual([]);
        expect(await contentStamp(db, id)).toEqual({ replacement: 1, lastOwn: 0 });

        await write(id, 'new ');
        expect(await updateRowsFor(id)).toBe(2);
        await compressYDocs(otherTab);
        expect(await updateRowsFor(id)).toBe(1);
        expect(await read(id)).toBe('new server');
      });
    });

    it('content saved again after a clear stays as it is', async () => {
      await inAnotherTab(async (otherTab) => {
        const compressing = compressDuring(otherTab, async () => {
          await clearPersistence(db, id);
          await saveContent(db, id, server);
        });
        await expect(compressing).rejects.toThrow(stale);

        expect(await read(id)).toBe('server');
        await compressYDocs(otherTab);
        expect(await read(id)).toBe('server');
      });
    });

    it('an edit saved meanwhile is kept', async () => {
      await inAnotherTab(async (otherTab) => {
        await compressDuring(otherTab, () => write(id, 'not '));

        expect(await read(id)).toBe('not refused');
        await compressYDocs(otherTab);
        expect(await updateRowsFor(id)).toBe(1);
        expect(await read(id)).toBe('not refused');
      });
    });
  });
});
