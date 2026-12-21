import 'fake-indexeddb/auto';
import { Dexie, type Table } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  attachPersistence,
  clearAllPersistence,
  clearPersistence,
  CONTENT_STORES,
  contentAddon,
  contentTables,
  saveContent,
  type ContentRow,
} from './persistence';

class TestDatabase extends Dexie {
  declare readonly contents: Table<ContentRow, string>;
  declare readonly meta: Table<{ id: string }, string>;

  constructor(name: string) {
    super(name, { addons: [contentAddon] });
    this.version(1).stores({ ...CONTENT_STORES, meta: 'id' });
  }
}

type UpdateRow = { i: number; k: string };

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

  it('rejects keys that are not a document’s', async () => {
    await expect(saveContent(db, 'not-a-uuid', docHolding('x'))).rejects.toThrow(/key/);
    expect(await db.contents.count()).toBe(0);
  });
});
