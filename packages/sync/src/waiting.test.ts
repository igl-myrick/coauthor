import 'fake-indexeddb/auto';
import { Dexie, RangeSet } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { createDocument, purgeDocument, renameDocument } from './documents';
import type { DocumentRecord } from './records';
import {
  markAllUploaded,
  seedDocument,
  seedGrant,
  seedRefusedEdits,
  seedRejectedChange,
  signIn,
  writeContent,
} from './testing';
import { recordOpened } from './userState';
import { waitingDocuments, watchWaitingDocuments, type WaitingDocument } from './waiting';

let db: LocalDatabase;
let userId: Uuid;
let stops: (() => void)[];

beforeEach(async () => {
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
  stops = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const stop of stops) stop();
  await db.delete();
});

/** A synced document the user owns. */
const seedOwned = async (): Promise<DocumentRecord> => {
  const doc = await seedDocument(db);
  await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
  return doc;
};

const waiting = (documentId: Uuid, overrides: Partial<WaitingDocument> = {}): WaitingDocument => ({
  documentId,
  mutationIds: [],
  content: [],
  unsaved: false,
  ...overrides,
});

const aMutation = expect.any(String) as Uuid;
const aRow = expect.any(Number) as number;

describe('waitingDocuments', () => {
  it('is empty when the server has everything', async () => {
    const doc = await seedOwned();
    await writeContent(db, doc.id);
    await markAllUploaded(db, doc.id);

    expect(await waitingDocuments(db)).toEqual([]);
  });

  it('tells a waiting rename from waiting content', async () => {
    const [renamed, written, both] = [await seedOwned(), await seedOwned(), await seedOwned()];
    await renameDocument(db, renamed.id, 'New');
    await writeContent(db, written.id);
    await renameDocument(db, both.id, 'New');
    await writeContent(db, both.id);

    const documents = await waitingDocuments(db);

    const content = [{ kind: 'content' as const, last: aRow }];
    expect(documents).toHaveLength(3);
    expect(documents).toEqual(
      expect.arrayContaining([
        waiting(renamed.id, { mutationIds: [aMutation] }),
        waiting(written.id, { content }),
        waiting(both.id, { mutationIds: [aMutation], content }),
      ]),
    );
  });

  it('gives the waiting entries oldest first', async () => {
    const doc = await seedOwned();
    await renameDocument(db, doc.id, 'New');
    const [first] = await db.outbox.toArray();
    if (first === undefined) throw new Error('no entry');
    // Keys sort after the first entry's, and before it in time.
    const older = 'ffffffff-ffff-7fff-bfff-ffffffffffff' as Uuid;
    await db.outbox.add({ ...first, mutationId: older, createdAt: '2000-01-01T00:00:00.000Z' });

    expect((await waitingDocuments(db))[0]?.mutationIds).toEqual([older, first.mutationId]);
  });

  it('tells content from comments', async () => {
    const doc = await seedOwned();
    await writeContent(db, doc.id);
    await writeContent(db, `${doc.id}:comments`);

    expect(await waitingDocuments(db)).toEqual([
      waiting(doc.id, {
        content: [
          { kind: 'content', last: aRow },
          { kind: 'comments', last: aRow },
        ],
      }),
    ]);
  });

  it('lists an open document with unsaved edits', async () => {
    const doc = await seedOwned();

    expect(await waitingDocuments(db, { unsaved: [doc.id, uuidv7()] })).toEqual([
      waiting(doc.id, { unsaved: true }),
    ]);
  });

  it('leaves out a document that was only opened', async () => {
    const doc = await seedOwned();
    await recordOpened(db, doc.id);

    expect(await waitingDocuments(db)).toEqual([]);
  });

  it('leaves out a rejected create, whatever else waits in it', async () => {
    const doc = await seedDocument(db, { version: 0, changeSeq: null, syncState: 'conflict' });
    await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
    await renameDocument(db, doc.id, 'New');
    await writeContent(db, doc.id);

    expect(await waitingDocuments(db, { unsaved: [doc.id] })).toEqual([]);
  });

  it('leaves out rejected changes and set-aside edits', async () => {
    const doc = await seedOwned();
    await seedRejectedChange(db, doc.id);
    await seedRefusedEdits(db, doc.id);
    await seedRefusedEdits(db, doc.id, { copy: null });

    expect(await waitingDocuments(db)).toEqual([]);
  });

  it('lists a document deleted forever', async () => {
    const doc = await seedOwned();
    await purgeDocument(db, doc.id);

    expect(await waitingDocuments(db)).toEqual([waiting(doc.id, { mutationIds: [aMutation] })]);
  });

  it('leaves out a document deleted forever before its create was sent', async () => {
    const id = await createDocument(db, { title: 'Draft' });
    await purgeDocument(db, id);

    expect(await waitingDocuments(db)).toEqual([]);
  });
});

type OnChange = (documents: WaitingDocument[]) => void;

/** Watches `db` until the test ends. */
const watch = (options: Parameters<typeof watchWaitingDocuments>[3] = { everyMs: 0 }) => {
  const onChange = vi.fn<OnChange>();
  const onError = vi.fn<(error: unknown) => void>();
  const watcher = watchWaitingDocuments(db, onChange, onError, options);
  stops.push(() => {
    watcher.stop();
  });
  return { onChange, onError, watcher };
};

/** Waits until `onChange` last got `documents`. */
const reported = (onChange: OnChange, documents: WaitingDocument[]) =>
  vi.waitFor(() => {
    expect(onChange).toHaveBeenLastCalledWith(documents);
  });

describe('watchWaitingDocuments', () => {
  it('watch reports now and after a rename, content and an upload', async () => {
    const doc = await seedOwned();
    const { onChange } = watch();
    await reported(onChange, []);

    await renameDocument(db, doc.id, 'New');
    await reported(onChange, [waiting(doc.id, { mutationIds: [aMutation] })]);
    await db.outbox.clear();
    await reported(onChange, []);
    await writeContent(db, doc.id);
    await reported(onChange, [waiting(doc.id, { content: [{ kind: 'content', last: aRow }] })]);
    await markAllUploaded(db, doc.id);
    await reported(onChange, []);
  });

  it('watch reads at most once every everyMs', async () => {
    const docs = [];
    for (let n = 0; n < 10; n += 1) docs.push(await seedOwned());
    const { onChange } = watch({ everyMs: 200 });
    await reported(onChange, []);

    // One document each, so every rename changes what there is to report.
    for (const doc of docs) await renameDocument(db, doc.id, 'New');

    await vi.waitFor(() => {
      expect(onChange.mock.lastCall?.[0]).toHaveLength(docs.length);
    });
    expect(onChange.mock.lastCall?.[0]).toEqual(
      expect.arrayContaining(docs.map(({ id }) => waiting(id, { mutationIds: [aMutation] }))),
    );
    expect(onChange.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('reads again when a page comes back from the back/forward cache', async () => {
    const doc = await seedOwned();
    let unsaved: Uuid[] = [];
    const { onChange } = watch({ everyMs: 0, unsaved: () => unsaved });
    await reported(onChange, []);

    unsaved = [doc.id];
    // What Dexie fires then: anything may have changed, in any database.
    Dexie.on.storagemutated.fire({ all: new RangeSet(-Infinity, [[]]) });

    await reported(onChange, [waiting(doc.id, { unsaved: true })]);
  });

  it('gives onError what onChange throws, and ends', async () => {
    const doc = await seedOwned();
    const onChange = vi.fn<OnChange>(() => {
      throw new Error('broken');
    });
    const onError = vi.fn<(error: unknown) => void>();
    const watcher = watchWaitingDocuments(db, onChange, onError, { everyMs: 0 });
    stops.push(() => {
      watcher.stop();
    });
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'broken' }));
    });

    await renameDocument(db, doc.id, 'New');
    // A second watcher that has seen the change shows the first had its chance.
    await reported(watch().onChange, [waiting(doc.id, { mutationIds: [aMutation] })]);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('reads the unsaved documents again on readAgain', async () => {
    const doc = await seedOwned();
    let unsaved: Uuid[] = [];
    const { onChange, watcher } = watch({ everyMs: 0, unsaved: () => unsaved });
    await reported(onChange, []);

    unsaved = [doc.id];
    watcher.readAgain();

    await reported(onChange, [waiting(doc.id, { unsaved: true })]);
  });

  it('readNow reads during the pause, and settles once onChange has it', async () => {
    const doc = await seedOwned();
    // A pause this long never ends here, so only readNow can bring the second report.
    const { onChange, watcher } = watch({ everyMs: 600_000 });
    await reported(onChange, []);

    await renameDocument(db, doc.id, 'New');
    await watcher.readNow();

    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith([waiting(doc.id, { mutationIds: [aMutation] })]);
  });

  it('readNow starts the pause again', async () => {
    const { onChange, watcher } = watch({ everyMs: 600_000 });
    await reported(onChange, []);
    await watcher.readNow();
    const transaction = vi.spyOn(db, 'transaction');

    watcher.readAgain();
    // As in the app's tests: nothing says "no read is coming", and a slow computer can't make
    // this fail.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(transaction).not.toHaveBeenCalled();
  });

  it('readNow starts a pause when none was under way', async () => {
    // The pauses end by hand; every other timer runs as usual.
    const everyMs = 600_000;
    const pauses: (() => void)[] = [];
    const real = setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
      if (ms !== everyMs) return real(run, ms);
      return pauses.push(run);
    }) as never);
    const { onChange, watcher } = watch({ everyMs });
    await reported(onChange, []);
    pauses[0]?.();
    // Lets the watch notice, so that it is idle.
    await new Promise((resolve) => real(resolve, 0));
    await watcher.readNow();
    expect(onChange).toHaveBeenCalledTimes(2);
    const transaction = vi.spyOn(db, 'transaction');

    watcher.readAgain();
    // As above.
    await new Promise((resolve) => real(resolve, 50));

    expect(transaction).not.toHaveBeenCalled();
  });

  it('readNow waits for a read that began after it, not one under way', async () => {
    const doc = await seedOwned();
    let unsaved: Uuid[] = [];
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const began = vi.fn();
    // The first read takes in what is unsaved now, then hangs until let go.
    const transaction = db.transaction.bind(db) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(db, 'transaction').mockImplementationOnce(((...args: unknown[]) => {
      began();
      return held.then(() => transaction(...args));
    }) as never);
    const { onChange, watcher } = watch({ everyMs: 600_000, unsaved: () => unsaved });
    expect(began).toHaveBeenCalledTimes(1);

    unsaved = [doc.id];
    const read = watcher.readNow();
    letGo();
    await read;

    expect(onChange.mock.calls).toEqual([[[]], [[waiting(doc.id, { unsaved: true })]]]);
  });

  it('readNow settles when its read fails, and when stopped', async () => {
    const { onChange, onError, watcher } = watch({ everyMs: 600_000 });
    await reported(onChange, []);
    vi.spyOn(db.outbox, 'toArray').mockImplementationOnce(() => {
      throw new Error('broken');
    });

    await watcher.readNow();
    expect(onError).toHaveBeenCalledTimes(1);
    // The failure ended it.
    await watcher.readNow();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('stop settles a readNow whose read has not begun', async () => {
    // The first read never ends, so the one readNow asks for never begins.
    vi.spyOn(db, 'transaction').mockReturnValueOnce(new Promise(() => undefined) as never);
    const { onChange, watcher } = watch({ everyMs: 600_000 });
    const read = watcher.readNow();

    watcher.stop();
    await read;

    expect(onChange).not.toHaveBeenCalled();
  });

  it('watch ignores other databases', async () => {
    const doc = await seedOwned();
    const other = createLocalDatabase(`test-${uuidv7()}`);
    const { onChange } = watch();
    await reported(onChange, []);

    await signIn(other);
    await renameDocument(db, doc.id, 'New');

    await reported(onChange, [waiting(doc.id, { mutationIds: [aMutation] })]);
    expect(onChange).toHaveBeenCalledTimes(2);
    await other.delete();
  });

  it('watch goes quiet when the database closes', async () => {
    const { onChange, onError, watcher } = watch();
    await reported(onChange, []);

    db.close();
    watcher.readAgain();

    // A read of our own, made after the watcher's, shows that one had its chance to fail.
    await expect(waitingDocuments(db)).rejects.toMatchObject({ name: 'DatabaseClosedError' });
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('calls onError once for another failing read, and ends', async () => {
    const doc = await seedOwned();
    const broken = vi.spyOn(db.outbox, 'toArray').mockImplementation(() => {
      throw new Error('broken');
    });
    const { onChange, onError, watcher } = watch();
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'broken' }));
    });

    broken.mockRestore();
    await renameDocument(db, doc.id, 'New');
    watcher.readAgain();
    // A second watcher that has seen the change shows the first had its chance.
    await reported(watch().onChange, [waiting(doc.id, { mutationIds: [aMutation] })]);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('stop ends it', async () => {
    const doc = await seedOwned();
    const { onChange, watcher } = watch();
    await reported(onChange, []);

    watcher.stop();
    await renameDocument(db, doc.id, 'New');
    watcher.readAgain();
    await reported(watch().onChange, [waiting(doc.id, { mutationIds: [aMutation] })]);

    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
