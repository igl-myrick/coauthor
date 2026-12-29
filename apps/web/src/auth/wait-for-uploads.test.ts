import 'fake-indexeddb/auto';
import { saveContent } from '@coauthor/editor/persistence';
import {
  bindUser,
  createDocument,
  documentsAtRisk,
  renameDocument,
  type LocalDatabase,
} from '@coauthor/sync';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { fakeContentManager } from '../test/fake-content';
import { testDatabase } from '../test/render-app';
import { putDocument } from '../test/seed';
import { createSessionStatusStore } from './session-status';
import { UPLOAD_WAIT_MS, waitForUploads } from './wait-for-uploads';

let db: LocalDatabase;
let content: ReturnType<typeof fakeContentManager>;
let sessionStatus: ReturnType<typeof createSessionStatusStore>;
const syncNow = vi.fn<() => void>();
const uploadNow = vi.fn<() => void>();
const onWaiting = vi.fn<() => void>();
let abort: AbortController;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
  content = fakeContentManager(db);
  sessionStatus = createSessionStatusStore();
  sessionStatus.setState({ hasSession: true });
  abort = new AbortController();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const mock of [syncNow, uploadNow, onWaiting]) mock.mockReset();
  await db.delete();
});

/** Starts waiting; `result` is what it ends with, `null` until then. */
function start() {
  const state: { result: Uuid[] | null; error: unknown } = { result: null, error: null };
  waitForUploads({
    db,
    content: content.manager,
    syncNow,
    uploadNow,
    sessionStatus,
    onWaiting,
    knownNotices: [],
    signal: abort.signal,
  }).then(
    (documents) => {
      state.result = documents.map(({ documentId }) => documentId);
    },
    (error: unknown) => {
      state.error = error;
    },
  );
  return state;
}

/** Waits for `done` without moving a faked clock, as `vi.waitFor` would. */
async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((resolve) => setImmediate(resolve));
}

async function startWaiting() {
  const state = start();
  await until(() => onWaiting.mock.calls.length > 0);
  expect(state.result).toBeNull();
  return state;
}

const endsWith = (state: { result: Uuid[] | null }, ids: Uuid[]) =>
  vi.waitFor(() => {
    expect(state.result).toEqual(ids);
  });

/** A synced document with a rename waiting. */
async function renamed(): Promise<Uuid> {
  const { id } = await putDocument(db);
  await renameDocument(db, id, 'Renamed');
  return id;
}

const rejectedCreate = async (): Promise<Uuid> =>
  (await putDocument(db, { version: 0, changeSeq: null, syncState: 'conflict' })).id;

const goOffline = () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
};

test('with nothing at risk, it ends at once', async () => {
  await endsWith(start(), []);
  expect(onWaiting).not.toHaveBeenCalled();
  expect(syncNow).not.toHaveBeenCalled();
  expect(uploadNow).not.toHaveBeenCalled();
});

test('offline, it ends at once', async () => {
  const id = await renamed();
  goOffline();
  await endsWith(start(), [id]);
  expect(onWaiting).not.toHaveBeenCalled();
});

test.each([false, null])('without a session (%s), it ends at once', async (hasSession) => {
  const id = await renamed();
  sessionStatus.setState({ hasSession });
  await endsWith(start(), [id]);
  expect(onWaiting).not.toHaveBeenCalled();
});

test('with only rejected creates, it ends at once', async () => {
  const id = await rejectedCreate();
  await endsWith(start(), [id]);
  expect(onWaiting).not.toHaveBeenCalled();
});

/** A synced document with a copy of refused edits kept, and nothing else at risk. */
async function withSetAside(): Promise<Uuid> {
  const { id } = await putDocument(db);
  await db.refusedEdits.add({
    id: uuidv7(),
    documentId: id,
    kind: 'content',
    role: 'viewer',
    refusedAt: new Date().toISOString(),
    copy: new Uint8Array([0, 0]),
    comments: 0,
  });
  return id;
}

test('with only changes set aside, it ends at once', async () => {
  const id = await withSetAside();
  await endsWith(start(), [id]);
  expect(onWaiting).not.toHaveBeenCalled();
  expect(syncNow).not.toHaveBeenCalled();
  expect(uploadNow).not.toHaveBeenCalled();
});

test('it ends once only a new notice is left, and lists it', async () => {
  const id = await renamed();
  const state = await startWaiting();
  await db.refusedEdits.add({
    id: uuidv7(),
    documentId: id,
    kind: 'comments',
    role: 'viewer',
    refusedAt: new Date().toISOString(),
    copy: null,
    comments: 1,
  });
  await db.outbox.clear();
  await endsWith(state, [id]);
});

test('it ends once only changes set aside are left', async () => {
  const id = await withSetAside();
  await renamed();
  const state = await startWaiting();
  await db.outbox.clear();
  await endsWith(state, [id]);
});

test('it asks for a sync and an upload, and ends once everything is in', async () => {
  await renamed();
  const state = await startWaiting();
  expect(syncNow).toHaveBeenCalledTimes(1);
  expect(uploadNow).toHaveBeenCalledTimes(1);

  await db.outbox.clear();

  await endsWith(state, []);
  expect(onWaiting).toHaveBeenCalledTimes(1);
});

test('it waits for edits that failed to save, and ends once the server has them', async () => {
  const { id } = await putDocument(db);
  content.setUnsaved([id]);
  const state = await startWaiting();

  content.setUnsaved([]);

  await endsWith(state, []);
});

test('edits that failed to save are still listed at the limit', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { id } = await putDocument(db);
  content.setUnsaved([id]);
  const state = await startWaiting();
  vi.advanceTimersByTime(UPLOAD_WAIT_MS);
  await until(() => state.result !== null);
  expect(state.result).toEqual([id]);
});

test('offline, edits that failed to save are listed at once', async () => {
  const { id } = await putDocument(db);
  content.setUnsaved([id]);
  goOffline();
  await endsWith(start(), [id]);
  expect(onWaiting).not.toHaveBeenCalled();
});

test('something else still at risk keeps it waiting once unsaved edits are in', async () => {
  const id = await renamed();
  content.setUnsaved([(await putDocument(db)).id]);
  const state = await startWaiting();
  content.setUnsaved([]);
  // The read an early end would make, twice over: time enough for it to show.
  await documentsAtRisk(db);
  await documentsAtRisk(db);
  expect(state.result).toBeNull();
  goOffline();
  window.dispatchEvent(new Event('offline'));
  await endsWith(state, [id]);
});

// The uploader skips a document the server doesn't have yet, and looks again only every 30 s.
test('it asks for an upload again once a new document is on the server', async () => {
  const id = await createDocument(db, { title: 'New' });
  const doc = new Y.Doc();
  doc.getText('t').insert(0, 'words');
  await saveContent(db, id, doc);
  const state = await startWaiting();
  expect(uploadNow).toHaveBeenCalledTimes(1);

  await db.transaction('rw', db.documents, db.outbox, async () => {
    await db.outbox.clear();
    await db.documents.update(id, { version: 1, changeSeq: 5, syncState: 'synced' });
  });

  await vi.waitFor(() => {
    expect(uploadNow).toHaveBeenCalledTimes(2);
  });
  expect(state.result).toBeNull();
});

test('it waits no longer than the limit', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const id = await renamed();
  const state = await startWaiting();

  vi.advanceTimersByTime(UPLOAD_WAIT_MS - 1);
  // The read an early end would make, twice over: time enough for it to show.
  await documentsAtRisk(db);
  await documentsAtRisk(db);
  expect(state.result).toBeNull();

  vi.advanceTimersByTime(1);
  await until(() => state.result !== null);
  expect(state.result).toEqual([id]);
  expect(UPLOAD_WAIT_MS).toBe(10_000);
});

test('it ends when the device goes offline', async () => {
  const id = await renamed();
  const state = await startWaiting();
  goOffline();
  window.dispatchEvent(new Event('offline'));
  await endsWith(state, [id]);
});

test('it ends when the session does', async () => {
  const id = await renamed();
  const state = await startWaiting();
  sessionStatus.setState({ hasSession: false });
  await endsWith(state, [id]);
});

test('it ends when only a rejected create is left', async () => {
  const id = await rejectedCreate();
  await renamed();
  const state = await startWaiting();
  await db.outbox.clear();
  await endsWith(state, [id]);
});

test('aborted, it rejects and does nothing more', async () => {
  await createDocument(db, { title: 'New' });
  const state = await startWaiting();
  abort.abort();
  await vi.waitFor(() => {
    expect(state.error).toBe(abort.signal.reason);
  });

  uploadNow.mockClear();
  await db.outbox.clear();
  await db.documents.toCollection().modify({ version: 1, changeSeq: 5 });
  await db.documents.count();
  expect(uploadNow).not.toHaveBeenCalled();
  expect(state.result).toBeNull();
});

test('a database that closes makes it reject by the limit', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await renamed();
  const state = await startWaiting();
  db.close({ disableAutoOpen: true });
  vi.advanceTimersByTime(UPLOAD_WAIT_MS);
  await until(() => state.error !== null);
  expect(state.error).toMatchObject({ name: 'DatabaseClosedError' });
});
