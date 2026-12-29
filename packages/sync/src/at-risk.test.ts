import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countRequests } from '@coauthor/editor/testing';
import { uuidv7, type Uuid } from '@coauthor/shared';
import {
  documentsAtRisk,
  noticesWithoutCopy,
  watchDocumentsAtRisk,
  type Agreed,
  type DocumentAtRisk,
} from './at-risk';
import { createLocalDatabase, type LocalDatabase } from './database';
import { createDocument, purgeDocument, renameDocument } from './documents';
import { leaveDocument, shareDocument } from './grants';
import { UnsyncedChangesError } from './errors';
import type { DocumentRecord } from './records';
import { bindUser, clearLocalData } from './session';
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

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
});

afterEach(async () => {
  await db.delete();
});

/** A synced document the user owns. */
const seedOwned = async (): Promise<DocumentRecord> => {
  const doc = await seedDocument(db);
  await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
  return doc;
};

const known = (doc: DocumentRecord): DocumentAtRisk => ({
  documentId: doc.id,
  title: doc.title,
  onlyHere: false,
  rejected: false,
  setAside: false,
  trashed: false,
  refused: false,
  unsent: true,
});

const gone = (documentId: Uuid): DocumentAtRisk => ({
  documentId,
  title: null,
  onlyHere: false,
  rejected: false,
  setAside: false,
  trashed: false,
  refused: false,
  unsent: true,
});

describe('documentsAtRisk', () => {
  it('is empty when the server has everything', async () => {
    const doc = await seedOwned();
    await writeContent(db, doc.id);
    await markAllUploaded(db, doc.id);

    expect(await documentsAtRisk(db)).toEqual([]);
  });

  it('takes no more requests with more documents', async () => {
    const requests = [];
    for (const upTo of [3, 30]) {
      while ((await db.documents.count()) < upTo) await recordOpened(db, (await seedOwned()).id);
      requests.push(await countRequests(() => documentsAtRisk(db)));
    }
    expect(requests[1]).toBe(requests[0]);
  });

  it('lists a document with a waiting rename, by its new title', async () => {
    const doc = await seedOwned();
    await renameDocument(db, doc.id, 'New');

    expect(await documentsAtRisk(db)).toEqual([{ ...known(doc), title: 'New' }]);
  });

  it('lists a document with a waiting share', async () => {
    const doc = await seedOwned();
    await shareDocument(db, doc.id, uuidv7(), 'viewer');

    expect(await documentsAtRisk(db)).toEqual([known(doc)]);
  });

  it('lists an open document with unsaved edits, once', async () => {
    const [unsaved, both] = [await seedOwned(), await seedOwned()];
    await renameDocument(db, both.id, 'New');

    const atRisk = await documentsAtRisk(db, { unsaved: [unsaved.id, both.id] });

    expect(atRisk).toHaveLength(2);
    expect(atRisk).toEqual(
      expect.arrayContaining([known(unsaved), { ...known(both), title: 'New' }]),
    );
  });

  it('leaves out unsaved edits of a document that is gone', async () => {
    expect(await documentsAtRisk(db, { unsaved: [uuidv7()] })).toEqual([]);
  });

  it('leaves out a document that was only opened', async () => {
    const doc = await seedOwned();
    await recordOpened(db, doc.id);

    expect(await documentsAtRisk(db)).toEqual([]);
  });

  it.each([
    ['content', ''],
    ['comments', ':comments'],
  ])('lists a document whose %s may not have uploaded', async (_, suffix) => {
    const doc = await seedOwned();
    await writeContent(db, `${doc.id}${suffix}`);

    expect(await documentsAtRisk(db)).toEqual([known(doc)]);
  });

  it('says a new document is only here', async () => {
    const documentId = await createDocument(db, { title: 'Draft' });

    expect(await documentsAtRisk(db)).toEqual([
      {
        documentId,
        title: 'Draft',
        onlyHere: true,
        rejected: false,
        setAside: false,
        trashed: false,
        refused: false,
        unsent: true,
      },
    ]);
  });

  it('lists a rejected create, even without content', async () => {
    const doc = await seedDocument(db, { version: 0, changeSeq: null, syncState: 'conflict' });

    expect(await documentsAtRisk(db)).toEqual([{ ...known(doc), onlyHere: true, rejected: true }]);
  });

  it('lists a document at risk in several ways once', async () => {
    const doc = await seedOwned();
    await renameDocument(db, doc.id, 'New');
    await writeContent(db, doc.id);
    await writeContent(db, `${doc.id}:comments`);

    expect(await documentsAtRisk(db)).toEqual([{ ...known(doc), title: 'New' }]);
  });

  it('lists a document the user left, without a title', async () => {
    const doc = await seedDocument(db);
    await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'editor' });
    await leaveDocument(db, doc.id);

    expect(await documentsAtRisk(db)).toEqual([gone(doc.id)]);
  });

  it('lists a document deleted forever, without a title', async () => {
    const doc = await seedOwned();
    await purgeDocument(db, doc.id);

    expect(await documentsAtRisk(db)).toEqual([gone(doc.id)]);
  });

  it('leaves out a document deleted forever before its create was sent', async () => {
    const id = await createDocument(db, { title: 'Draft' });
    await purgeDocument(db, id);

    expect(await documentsAtRisk(db)).toEqual([]);
  });

  it('lists a document deleted forever once its create may have been sent', async () => {
    const id = await createDocument(db, { title: 'Draft' });
    await db.outbox.toCollection().modify({ attempts: 1 });
    await purgeDocument(db, id);

    expect(await documentsAtRisk(db)).toEqual([gone(id)]);
  });

  it('leaves out content whose document is not on the device', async () => {
    await writeContent(db, uuidv7());

    expect(await documentsAtRisk(db)).toEqual([]);
  });

  it('leaves out changes the server already rejected', async () => {
    const doc = await seedOwned();
    await seedRejectedChange(db, doc.id);

    expect(await documentsAtRisk(db)).toEqual([]);
  });

  it('lists a document with a copy set aside, once', async () => {
    const doc = await seedOwned();
    await seedRefusedEdits(db, doc.id);
    await seedRefusedEdits(db, doc.id);

    expect(await documentsAtRisk(db)).toEqual([{ ...known(doc), setAside: true, unsent: false }]);
  });

  it('leaves out refused edits without a copy', async () => {
    const doc = await seedOwned();
    await seedRefusedEdits(db, doc.id, { copy: null });

    expect(await documentsAtRisk(db)).toEqual([]);
  });

  it('tells a copy set aside from an edit that waits', async () => {
    const doc = await seedOwned();
    await seedRefusedEdits(db, doc.id);
    await writeContent(db, doc.id);

    expect(await documentsAtRisk(db)).toEqual([{ ...known(doc), setAside: true, unsent: true }]);
  });

  it('marks a document in Trash', async () => {
    const doc = await seedDocument(db, { deletedAt: '2026-12-20T09:00:00.000Z' });
    await seedRefusedEdits(db, doc.id);

    expect(await documentsAtRisk(db)).toEqual([
      { ...known(doc), setAside: true, trashed: true, unsent: false },
    ]);
  });

  it('lists a new notice without a copy, but not one from before', async () => {
    const [before, since] = [await seedOwned(), await seedOwned()];
    await seedRefusedEdits(db, before.id, { copy: null });
    const knownNotices = await noticesWithoutCopy(db);
    await seedRefusedEdits(db, since.id, { copy: null });

    expect(await documentsAtRisk(db, { knownNotices })).toEqual([
      { ...known(since), refused: true, unsent: false },
    ]);
  });

  it('lists a document with a waiting edit, a copy and a new notice once', async () => {
    const doc = await seedOwned();
    await writeContent(db, doc.id);
    await seedRefusedEdits(db, doc.id);
    await seedRefusedEdits(db, doc.id, { kind: 'comments', copy: null, comments: 1 });

    expect(await documentsAtRisk(db, { knownNotices: [] })).toEqual([
      { ...known(doc), setAside: true, refused: true },
    ]);
  });
});

describe('noticesWithoutCopy', () => {
  it('leaves out refused edits with a copy', async () => {
    const doc = await seedOwned();
    await seedRefusedEdits(db, doc.id);
    const notice = await seedRefusedEdits(db, doc.id, { copy: null });

    expect(await noticesWithoutCopy(db)).toEqual([notice]);
  });
});

const agreed = (documentId: Uuid, shown: Partial<Agreed> = {}): Agreed => ({
  documentId,
  setAside: false,
  refused: false,
  ...shown,
});

describe('clearLocalData with a new notice without a copy', () => {
  it('refuses until it was shown', async () => {
    const doc = await seedOwned();
    const knownNotices = await noticesWithoutCopy(db);
    await seedRefusedEdits(db, doc.id, { copy: null });

    for (const shown of [[], [agreed(doc.id)]]) {
      await expect(
        clearLocalData(db, userId, { agreed: shown, knownNotices }),
      ).rejects.toBeInstanceOf(UnsyncedChangesError);
    }
    expect(await db.refusedEdits.count()).toBe(1);

    await clearLocalData(db, userId, { agreed: [agreed(doc.id, { refused: true })], knownNotices });
    expect(await db.refusedEdits.count()).toBe(0);
  });

  it("doesn't refuse for one from before", async () => {
    const doc = await seedOwned();
    await seedRefusedEdits(db, doc.id, { copy: null });

    await clearLocalData(db, userId, { knownNotices: await noticesWithoutCopy(db) });

    expect(await db.refusedEdits.count()).toBe(0);
  });

  it("doesn't stop another account from signing in", async () => {
    const doc = await seedOwned();
    await seedRefusedEdits(db, doc.id, { copy: null });

    expect(await bindUser(db, uuidv7())).toBe('switched');
  });
});

describe('clearLocalData with a copy set aside', () => {
  it("refuses in a document shown without it, though it doesn't for a new edit", async () => {
    const doc = await seedOwned();
    await renameDocument(db, doc.id, 'New');
    await seedRefusedEdits(db, doc.id);

    await expect(clearLocalData(db, userId, { agreed: [agreed(doc.id)] })).rejects.toBeInstanceOf(
      UnsyncedChangesError,
    );
    expect(await db.refusedEdits.count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);

    await writeContent(db, doc.id);
    await clearLocalData(db, userId, { agreed: [agreed(doc.id, { setAside: true })] });
    expect(await db.refusedEdits.count()).toBe(0);
  });

  it("doesn't refuse because the document went to Trash since", async () => {
    const doc = await seedOwned();
    await seedRefusedEdits(db, doc.id);
    await db.documents.update(doc.id, { deletedAt: '2026-12-20T09:00:00.000Z' });

    await clearLocalData(db, userId, { agreed: [agreed(doc.id, { setAside: true })] });

    expect(await db.refusedEdits.count()).toBe(0);
  });

  it('refuses until the document is in `agreed`', async () => {
    const doc = await seedOwned();
    await seedRefusedEdits(db, doc.id);

    await expect(clearLocalData(db, userId)).rejects.toBeInstanceOf(UnsyncedChangesError);
    expect(await db.refusedEdits.count()).toBe(1);

    await clearLocalData(db, userId, { agreed: [agreed(doc.id, { setAside: true })] });
    expect(await db.refusedEdits.count()).toBe(0);
  });
});

describe('watchDocumentsAtRisk', () => {
  it('reports the list now and after each change, until unsubscribed', async () => {
    const doc = await seedOwned();
    const onChange = vi.fn<(documents: DocumentAtRisk[]) => void>();
    const stop = watchDocumentsAtRisk(db, onChange, vi.fn());
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith([]);
    });

    await renameDocument(db, doc.id, 'New');
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith([{ ...known(doc), title: 'New' }]);
    });
    await db.outbox.clear();
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith([]);
    });

    stop();
    onChange.mockClear();
    await renameDocument(db, doc.id, 'Newer');
    // A second watcher that has seen the change shows the first had its chance.
    const later = vi.fn<(documents: DocumentAtRisk[]) => void>();
    const stopLater = watchDocumentsAtRisk(db, later, vi.fn());
    await vi.waitFor(() => {
      expect(later).toHaveBeenLastCalledWith([{ ...known(doc), title: 'Newer' }]);
    });
    stopLater();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('notices an upload', async () => {
    const doc = await seedOwned();
    await writeContent(db, doc.id);
    const onChange = vi.fn<(documents: DocumentAtRisk[]) => void>();
    const stop = watchDocumentsAtRisk(db, onChange, vi.fn());
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith([known(doc)]);
    });

    await markAllUploaded(db, doc.id);

    await vi.waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith([]);
    });
    stop();
  });

  // Not a closed database: Dexie's live queries go quiet then.
  it('reports a read that fails', async () => {
    const onError = vi.fn();
    vi.spyOn(db.outbox, 'toArray').mockImplementation(() => {
      throw new Error('broken');
    });

    watchDocumentsAtRisk(db, vi.fn(), onError);

    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'broken' }));
    });
  });
});
