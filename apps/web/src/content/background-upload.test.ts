import 'fake-indexeddb/auto';
import { attachPersistence, saveContent, waitingContent } from '@coauthor/editor/persistence';
import { uuidv7, type DocumentKind, type Uuid } from '@coauthor/shared';
import { bindUser, type DocumentRecord, type LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { testDatabase } from '../test/render-app';
import { putDocument, putGrant } from '../test/seed';
import { startBackgroundUpload, type BackgroundUpload } from './background-upload';
import type { UploadOutcome } from './content-manager';

const FINISHED: UploadOutcome = { kind: 'finished', refused: [] };
const INTERRUPTED: UploadOutcome = { kind: 'interrupted' };

let db: LocalDatabase;
let userId: Uuid;
const uploaders: BackgroundUpload[] = [];

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
});

afterEach(async () => {
  for (const uploader of uploaders.splice(0)) await uploader.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await db.delete();
});

/**
 * Web Locks as far as the uploader needs them: exclusive requests of a name are granted in turn,
 * shared ones together, a waiting request can be aborted, and `query` lists what is held.
 */
function fakeLocks() {
  type Request = { name: string; mode: LockMode; grant: () => void };
  const held: Request[] = [];
  const pending: Request[] = [];

  function grantWaiting(): void {
    for (const request of [...pending]) {
      const blocked = held.some(
        (other) =>
          other.name === request.name && (other.mode === 'exclusive' || request.mode !== 'shared'),
      );
      if (blocked) continue;
      pending.splice(pending.indexOf(request), 1);
      held.push(request);
      request.grant();
    }
  }

  // The overloads differ only in whether options come before the callback, which is last.
  function request(name: string, ...rest: unknown[]): Promise<unknown> {
    const callback = rest.at(-1) as LockGrantedCallback<unknown>;
    const options: LockOptions = rest.length > 1 ? (rest[0] as LockOptions) : {};
    const mode = options.mode ?? 'exclusive';
    return new Promise((resolve, reject) => {
      const entry: Request = {
        name,
        mode,
        grant: () => {
          void Promise.resolve()
            .then(() => callback({ name, mode }))
            .then(resolve, reject)
            .finally(() => {
              held.splice(held.indexOf(entry), 1);
              grantWaiting();
            });
        },
      };
      options.signal?.addEventListener('abort', () => {
        const at = pending.indexOf(entry);
        if (at === -1) return;
        pending.splice(at, 1);
        reject(new DOMException('Aborted', 'AbortError'));
      });
      pending.push(entry);
      grantWaiting();
    });
  }

  /** Holds `name` until the result is called. */
  function hold(name: string, mode: LockMode = 'exclusive'): () => void {
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    void request(name, { mode }, () => released);
    return () => {
      release();
    };
  }

  const locks = {
    request,
    query: () =>
      Promise.resolve({ held: held.map(({ name, mode }) => ({ name, mode })), pending: [] }),
  } as Pick<LockManager, 'request' | 'query'>;
  return { locks, hold };
}

/**
 * A content manager's uploads, each answered by `answer`, or left for the test to answer when it
 * returns `undefined`.
 */
function scriptedContent(answer: (documentId: Uuid) => UploadOutcome | undefined = () => FINISHED) {
  const calls: { documentId: Uuid; userId: Uuid; finish: (outcome: UploadOutcome) => void }[] = [];
  let active = 0;
  let peak = 0;
  const releasedListeners = new Set<() => void>();
  const content = {
    onReleased(listener: () => void) {
      releasedListeners.add(listener);
      return () => {
        releasedListeners.delete(listener);
      };
    },
    uploadInBackground(documentId: Uuid, owner: Uuid): Promise<UploadOutcome> {
      peak = Math.max(peak, ++active);
      return new Promise<UploadOutcome>((resolve) => {
        const finish = (outcome: UploadOutcome) => {
          active -= 1;
          resolve(outcome);
        };
        calls.push({ documentId, userId: owner, finish });
        const outcome = answer(documentId);
        if (outcome !== undefined) finish(outcome);
      });
    },
  };
  return {
    content,
    /** As when a screen closes a document. */
    release: () => {
      for (const listener of releasedListeners) listener();
    },
    calls,
    peak: () => peak,
    uploaded: () => calls.map((call) => call.documentId),
    timesUploaded: (documentId: Uuid) =>
      calls.filter((call) => call.documentId === documentId).length,
  };
}

function start(
  content: Parameters<typeof startBackgroundUpload>[0]['content'],
  options: Partial<Parameters<typeof startBackgroundUpload>[0]> = {},
): BackgroundUpload {
  const uploader = startBackgroundUpload({
    db,
    content,
    locks: fakeLocks().locks,
    events: new EventTarget(),
    ...options,
  });
  if (uploader === null) throw new Error('It did not start');
  uploaders.push(uploader);
  return uploader;
}

function textDoc(text: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getText('t').insert(0, text);
  return doc;
}

let lastId = '';

/**
 * An ID after every one before it. The uploader takes documents in ID order, and two `uuidv7`
 * of the same millisecond fall either way round.
 */
function nextId(): Uuid {
  let id = uuidv7();
  while (id <= lastId) id = uuidv7();
  lastId = id;
  return id;
}

/** A document with content waiting, on the server unless `overrides` say otherwise. */
async function waitingDocument(overrides: Partial<DocumentRecord> = {}): Promise<Uuid> {
  const { id } = await putDocument(db, { id: nextId(), ...overrides });
  await saveContent(db, id, textDoc('a'));
  return id;
}

/** Saves one more edit to the content of a document. */
async function editContent(documentId: Uuid): Promise<void> {
  const before = await lastRow(documentId);
  const doc = new Y.Doc();
  const persistence = attachPersistence(db, doc, documentId);
  await persistence.whenSynced;
  doc.getText('t').insert(0, 'b');
  await vi.waitFor(async () => {
    expect(await lastRow(documentId)).toBeGreaterThan(before);
  });
  await persistence.detach();
}

async function lastRow(documentId: Uuid): Promise<number> {
  const waiting = await waitingContent(db);
  return waiting.find((each) => each.documentId === documentId)?.last ?? 0;
}

test('uploads each waiting document once it holds the lock', async () => {
  const first = await waitingDocument();
  const second = await waitingDocument();
  const { locks, hold } = fakeLocks();
  const release = hold(`coauthor-upload:${db.name}`);
  const { content, calls, uploaded } = scriptedContent();
  const events = new EventTarget();
  const uploader = start(content, { locks, events });
  const reads = vi.spyOn(db.syncMeta, 'get');

  uploader.uploadNow();
  events.dispatchEvent(new Event('focus'));
  expect(reads).not.toHaveBeenCalled();
  release();

  await vi.waitFor(() => {
    expect(uploaded()).toEqual([first, second]);
  });
  expect(calls.map((call) => call.userId)).toEqual([userId, userId]);
});

test('looks again on focus, online, uploadNow and the interval', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  await waitingDocument();
  const { content, calls } = scriptedContent();
  const events = new EventTarget();
  const uploader = start(content, { events });
  const uploads = (count: number) =>
    vi.waitFor(() => {
      expect(calls).toHaveLength(count);
    });
  await uploads(1);

  events.dispatchEvent(new Event('focus'));
  await uploads(2);
  events.dispatchEvent(new Event('online'));
  await uploads(3);
  uploader.uploadNow();
  await uploads(4);
  vi.advanceTimersByTime(30_000);
  await uploads(5);

  online.mockReturnValue(false);
  const reads = vi.spyOn(db.syncMeta, 'get');
  vi.advanceTimersByTime(30_000);
  // A round reads who is signed in as soon as it starts.
  expect(reads).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  vi.advanceTimersByTime(30_000);
  await uploads(6);
});

test('looks as soon as a document closes, and leaves it alone when nothing waits', async () => {
  const { content, release, uploaded } = scriptedContent();
  const reads = vi.spyOn(db.syncMeta, 'get');
  start(content);
  await vi.waitFor(() => {
    expect(reads).toHaveBeenCalledTimes(1);
  });
  // Closed with nothing waiting.
  await putDocument(db, { id: nextId() });
  release();
  await vi.waitFor(() => {
    expect(reads).toHaveBeenCalledTimes(2);
  });

  const documentId = await waitingDocument();
  release();

  await vi.waitFor(() => {
    expect(uploaded()).toEqual([documentId]);
  });
});

test('offline, a document that closes waits for the connection', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { content, release, uploaded } = scriptedContent();
  const reads = vi.spyOn(db.syncMeta, 'get');
  const events = new EventTarget();
  start(content, { events });
  await vi.waitFor(() => {
    expect(reads).toHaveBeenCalledTimes(1);
  });
  const documentId = await waitingDocument();

  release();
  // A round reads who is signed in as soon as it starts.
  expect(reads).toHaveBeenCalledTimes(1);
  online.mockReturnValue(true);
  events.dispatchEvent(new Event('online'));

  await vi.waitFor(() => {
    expect(uploaded()).toEqual([documentId]);
  });
});

test('a tab without the lock asks the one that has it', async () => {
  const { locks } = fakeLocks();
  const holder = scriptedContent();
  const other = scriptedContent();
  start(holder.content, { locks });
  const asking = start(other.content, { locks });
  const documentId = await waitingDocument();

  other.release();
  await vi.waitFor(() => {
    expect(holder.uploaded()).toEqual([documentId]);
  });
  asking.uploadNow();
  await vi.waitFor(() => {
    expect(holder.uploaded()).toEqual([documentId, documentId]);
  });
  expect(other.calls).toHaveLength(0);
});

test('a stopped one ignores other tabs, and closing documents', async () => {
  const { content, release } = scriptedContent();
  const uploader = start(content);
  const closed = vi.spyOn(BroadcastChannel.prototype, 'close');
  await uploader.stop();
  expect(closed).toHaveBeenCalledTimes(1);
  await waitingDocument();
  const reads = vi.spyOn(db.syncMeta, 'get');
  const channels = [0, 1].map(() => new BroadcastChannel(`coauthor-upload:${db.name}`));
  const [from, to] = channels;
  const heard = vi.fn<() => void>();
  if (to !== undefined) to.onmessage = heard;

  release();
  from?.postMessage('upload-now');
  // Delivered to every channel of that name, so to the stopped one's too if it were open.
  await vi.waitFor(() => {
    expect(heard).toHaveBeenCalled();
  });
  for (const channel of channels) channel.close();

  expect(reads).not.toHaveBeenCalled();
});

test('it ignores messages it doesn’t know', async () => {
  const { content, uploaded } = scriptedContent();
  const reads = vi.spyOn(db.syncMeta, 'get');
  start(content);
  await vi.waitFor(() => {
    expect(reads).toHaveBeenCalledTimes(1);
  });
  const documentId = await waitingDocument();
  const channel = new BroadcastChannel(`coauthor-upload:${db.name}`);

  channel.postMessage({ type: 'from another version' });
  channel.postMessage('upload-now');
  await vi.waitFor(() => {
    expect(uploaded()).toEqual([documentId]);
  });
  channel.close();

  expect(reads.mock.calls.length).toBe(3); // a round reads it twice for one upload
});

test('works without BroadcastChannel', async () => {
  vi.stubGlobal('BroadcastChannel', undefined);
  try {
    const { locks } = fakeLocks();
    const { content, release, uploaded } = scriptedContent();
    const holder = start(content, { locks });
    const other = start(scriptedContent().content, { locks });
    const documentId = await waitingDocument();

    other.uploadNow();
    release();
    await vi.waitFor(() => {
      expect(uploaded()).toContain(documentId);
    });
    await holder.stop();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('skips a document whose create hasn’t synced, or was rejected', async () => {
  await waitingDocument({ changeSeq: null, version: 0, syncState: 'pending' });
  await waitingDocument({ changeSeq: null, version: 0, syncState: 'conflict' });
  // Content without a metadata row.
  await saveContent(db, nextId(), textDoc('a'));
  // Looked at last, one at a time: by its upload, the others have been passed over.
  const synced = await waitingDocument();
  const { content, uploaded } = scriptedContent();

  start(content, { concurrency: 1 });

  await vi.waitFor(() => {
    expect(uploaded()).toContain(synced);
  });
  expect(uploaded()).toEqual([synced]);
});

test('skips a document open in any tab', async () => {
  const open = await waitingDocument();
  const closed = await waitingDocument();
  const { locks, hold } = fakeLocks();
  const close = hold(`coauthor-open:${db.name}:${open}`, 'shared');
  const { content, uploaded, timesUploaded } = scriptedContent();

  const uploader = start(content, { locks, concurrency: 1 });

  await vi.waitFor(() => {
    expect(uploaded()).toEqual([closed]);
  });
  close();
  uploader.uploadNow();
  await vi.waitFor(() => {
    expect(timesUploaded(open)).toBe(1);
  });
});

test('skips everything when nobody is signed in', async () => {
  const documentId = await waitingDocument();
  await db.syncMeta.delete('userId');
  const { content, calls } = scriptedContent();
  const reads = vi.spyOn(db.syncMeta, 'get');
  const uploader = start(content);
  await vi.waitFor(() => {
    expect(reads).toHaveBeenCalled();
  });

  await bindUser(db, userId);
  uploader.uploadNow();

  await vi.waitFor(() => {
    expect(calls).not.toHaveLength(0);
  });
  // The round without a user uploaded nothing, or it would be listed before this one.
  expect(calls.map((call) => [call.documentId, call.userId])).toEqual([[documentId, userId]]);
});

test('skips a document if someone else has signed in before its turn', async () => {
  const first = await waitingDocument();
  await waitingDocument();
  const { content, calls } = scriptedContent(() => undefined);
  const uploader = start(content, { concurrency: 1 });
  await vi.waitFor(() => {
    expect(calls).toHaveLength(1);
  });

  const next = uuidv7();
  await db.syncMeta.put({ key: 'userId', value: next });
  uploader.uploadNow();
  calls[0]?.finish(FINISHED);

  await vi.waitFor(() => {
    expect(calls).toHaveLength(2);
  });
  // The round after, for the new user: the first round passed the second document over.
  expect([calls[1]?.documentId, calls[1]?.userId]).toEqual([first, next]);
});

test('skips a document removed while it is being checked', async () => {
  const removed = await waitingDocument();
  const kept = await waitingDocument();
  const { locks } = fakeLocks();
  const query = locks.query.bind(locks);
  locks.query = async () => {
    await db.documents.delete(removed);
    return query();
  };
  const { content, uploaded } = scriptedContent();
  start(content, { locks, concurrency: 1 });
  await vi.waitFor(() => {
    expect(uploaded()).toEqual([kept]);
  });
});

test('uploads at most three at a time, and a trigger meanwhile adds one round after', async () => {
  for (let i = 0; i < 5; i += 1) await waitingDocument();
  const { content, calls, peak } = scriptedContent(() => undefined);
  const events = new EventTarget();
  const uploader = start(content, { events });
  await vi.waitFor(() => {
    expect(calls).toHaveLength(3);
  });

  uploader.uploadNow();
  events.dispatchEvent(new Event('focus'));

  // Both rounds, answering one upload at a time.
  for (let i = 0; i < 10; i += 1) {
    await vi.waitFor(() => {
      expect(calls.length).toBeGreaterThan(i);
    });
    calls[i]?.finish(FINISHED);
  }
  expect(calls).toHaveLength(10);
  expect(new Set(calls.slice(0, 5).map((call) => call.documentId)).size).toBe(5);
  expect(peak()).toBe(3);
});

test('one that never answers, is unreadable or throws doesn’t stop the others', async () => {
  const silent = await waitingDocument();
  const unreadable = await waitingDocument();
  const throwing = await waitingDocument();
  const interrupted = await waitingDocument();
  const fine = await waitingDocument();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const scripted = scriptedContent((documentId) => {
    if (documentId === silent) return undefined;
    if (documentId === unreadable) return { kind: 'unreadable' };
    return documentId === interrupted ? INTERRUPTED : FINISHED;
  });
  const content = {
    ...scripted.content,
    uploadInBackground(documentId: Uuid, owner: Uuid) {
      const outcome = scripted.content.uploadInBackground(documentId, owner);
      return documentId === throwing
        ? outcome.then(() => Promise.reject(new Error('no')))
        : outcome;
    },
  };
  const uploader = start(content);

  await vi.waitFor(() => {
    expect(scripted.uploaded()).toEqual([silent, unreadable, throwing, interrupted, fine]);
  });
  scripted.calls[0]?.finish(INTERRUPTED);
  uploader.uploadNow();

  await vi.waitFor(() => {
    expect(scripted.timesUploaded(fine)).toBe(2);
  });
  expect(scripted.timesUploaded(silent)).toBe(2);
  expect(scripted.timesUploaded(throwing)).toBe(2);
  expect(scripted.timesUploaded(interrupted)).toBe(2);
  expect(scripted.timesUploaded(unreadable)).toBe(1);
  expect(warn).toHaveBeenCalledWith(
    'Uploading changes in closed documents failed',
    new Error('no'),
  );
});

test('an interrupted upload is tried again in the next round', async () => {
  const interrupted = await waitingDocument();
  const after = await waitingDocument();
  const outcomes = [INTERRUPTED, INTERRUPTED];
  const { content, uploaded } = scriptedContent((documentId) =>
    documentId === interrupted ? (outcomes.shift() ?? FINISHED) : FINISHED,
  );
  const uploader = start(content, { concurrency: 1 });

  // Each round takes the documents in turn, so the last one's upload ends it.
  const round = [interrupted, after];
  await vi.waitFor(() => {
    expect(uploaded()).toEqual(round);
  });
  uploader.uploadNow();
  await vi.waitFor(() => {
    expect(uploaded()).toEqual([...round, ...round]);
  });
  uploader.uploadNow();
  await vi.waitFor(() => {
    expect(uploaded()).toEqual([...round, ...round, ...round]);
  });
});

/**
 * An uploader whose upload of `refused` finishes with `kinds` refused. `nextRound` runs a round
 * and resolves once it has passed `refused` over or uploaded it: a document looked at after it,
 * one at a time, has been uploaded again.
 */
async function refusing(refused: Uuid, kinds: DocumentKind[] = ['content']) {
  const after = await waitingDocument();
  const scripted = scriptedContent((documentId) =>
    documentId === refused ? { kind: 'finished', refused: kinds } : FINISHED,
  );
  const uploader = start(scripted.content, { concurrency: 1 });
  let rounds = 0;
  const roundDone = () => {
    rounds += 1;
    return vi.waitFor(() => {
      expect(scripted.timesUploaded(after)).toBe(rounds);
    });
  };
  await roundDone();
  return {
    times: () => scripted.timesUploaded(refused),
    nextRound: () => {
      uploader.uploadNow();
      return roundDone();
    },
  };
}

test('refused changes are tried again only when something changed', async () => {
  const documentId = await waitingDocument();
  // No grant of the user's own yet.
  const { times, nextRound } = await refusing(documentId);
  expect(times()).toBe(1);

  await nextRound();
  expect(times()).toBe(1);

  await db.documents.update(documentId, { changeSeq: 20 });
  await nextRound();
  expect(times()).toBe(2);
  await nextRound();
  expect(times()).toBe(2);

  await putGrant(db, documentId, userId, 'editor');
  await nextRound();
  expect(times()).toBe(3);
  await nextRound();
  expect(times()).toBe(3);

  await db.accessGrants.update(['document', documentId, 'user', userId], { changeSeq: 30 });
  await nextRound();
  expect(times()).toBe(4);
  await nextRound();
  expect(times()).toBe(4);

  await editContent(documentId);
  await nextRound();
  expect(times()).toBe(5);
  await nextRound();
  expect(times()).toBe(5);
});

test('a change to the document during a refused upload brings another try', async () => {
  const documentId = await waitingDocument();
  const { content, calls } = scriptedContent(() => undefined);
  const uploader = start(content);
  await vi.waitFor(() => {
    expect(calls).toHaveLength(1);
  });

  await db.documents.update(documentId, { changeSeq: 20 });
  uploader.uploadNow();
  calls[0]?.finish({ kind: 'finished', refused: ['content'] });

  await vi.waitFor(() => {
    expect(calls).toHaveLength(2);
  });
});

test('a new comment uploads though the content was refused', async () => {
  const documentId = await waitingDocument();
  const { times, nextRound } = await refusing(documentId);
  await nextRound();
  expect(times()).toBe(1);

  await saveContent(db, `${documentId}:comments`, textDoc('a comment'));
  await nextRound();

  expect(times()).toBe(2);
});

test('a read cancelled by the browser is logged only once the page outlives it', async () => {
  await waitingDocument();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  // As Dexie passes it on.
  const cancelled = Object.assign(new Error('Aborted'), { name: 'AbortError' });
  const failed = new Error('no');
  const rows = vi.spyOn(db.documents, 'get').mockRejectedValueOnce(cancelled);
  rows.mockRejectedValue(failed);
  const uploader = start(scriptedContent().content);
  // Before the first round it holds no lock yet, and wouldn't be asked.
  await vi.waitFor(() => {
    expect(rows).toHaveBeenCalled();
  });
  uploader.uploadNow();

  // The next round's failure is logged first, though it came later.
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalled();
  });
  const logged = 'Uploading changes in closed documents failed';
  expect(warn.mock.calls).toEqual([[logged, failed]]);
  await vi.waitFor(
    () => {
      expect(warn.mock.calls).toEqual([
        [logged, failed],
        [logged, cancelled],
      ]);
    },
    { timeout: 3000 },
  );
  rows.mockRestore();
});

test('a database error is logged once a round, and later rounds still run', async () => {
  const first = await waitingDocument();
  const second = await waitingDocument();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = new Error('closed for an upgrade');
  const { content, calls, uploaded } = scriptedContent();
  const rows = vi.spyOn(db.documents, 'get').mockRejectedValue(error);
  const uploader = start(content);

  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledWith('Uploading changes in closed documents failed', error);
  });
  expect(rows).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledTimes(1);
  rows.mockRestore();

  // The round's first read.
  vi.spyOn(db.syncMeta, 'get').mockRejectedValueOnce(error);
  uploader.uploadNow();
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledTimes(2);
  });
  expect(calls).toHaveLength(0);

  uploader.uploadNow();
  await vi.waitFor(() => {
    expect(uploaded()).toEqual([first, second]);
  });
});

test('stop starts nothing more and releases the lock', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const first = await waitingDocument();
  const second = await waitingDocument();
  const { locks } = fakeLocks();
  const events = new EventTarget();
  const removed = vi.spyOn(events, 'removeEventListener');
  const stopped = scriptedContent(() => undefined);
  const uploader = start(stopped.content, { locks, events, concurrency: 1 });
  await vi.waitFor(() => {
    expect(stopped.calls).toHaveLength(1);
  });
  uploader.uploadNow();

  // Without waiting for the upload in flight.
  await uploader.stop();

  expect(removed.mock.calls.map(([type]) => type).sort()).toEqual(['focus', 'online']);
  expect(vi.getTimerCount()).toBe(0);
  const next = scriptedContent();
  start(next.content, { locks, concurrency: 1 });
  stopped.calls[0]?.finish(FINISHED);
  uploader.uploadNow();
  events.dispatchEvent(new Event('focus'));
  await vi.waitFor(() => {
    expect(next.uploaded()).toEqual([first, second]);
  });
  expect(stopped.calls).toHaveLength(1);
});

test('stop before the lock is granted withdraws the request', async () => {
  const documentId = await waitingDocument();
  const { locks, hold } = fakeLocks();
  const release = hold(`coauthor-upload:${db.name}`);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const stopped = scriptedContent();
  const uploader = start(stopped.content, { locks });

  await uploader.stop();
  release();

  const next = scriptedContent();
  start(next.content, { locks });
  await vi.waitFor(() => {
    expect(next.uploaded()).toEqual([documentId]);
  });
  expect(stopped.calls).toHaveLength(0);
  expect(warn).not.toHaveBeenCalled();
});

test('a read that fails after stop is not logged', async () => {
  await waitingDocument();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let fail: (error: Error) => void = () => {};
  const rows = vi.spyOn(db.documents, 'get').mockReturnValue(
    // Only awaited: a plain promise will do for Dexie's.
    new Promise<never>((_, reject) => (fail = reject)) as unknown as ReturnType<
      typeof db.documents.get
    >,
  );
  const uploader = start(scriptedContent().content);
  await vi.waitFor(() => {
    expect(rows).toHaveBeenCalled();
  });

  await uploader.stop();
  fail(new Error('closed'));
  // The round ends in the microtasks after the rejection; a task later, it has.
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(warn).not.toHaveBeenCalled();
});

test('without Web Locks it is null and warns once', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

  expect(
    startBackgroundUpload({ db, content: scriptedContent().content, locks: undefined }),
  ).toBeNull();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(
    'Uploading closed documents is off: Web Locks need a secure context (HTTPS or localhost).',
  );
});

test('comments a refused upload didn’t get to are tried in the next round', async () => {
  const documentId = await waitingDocument();
  await saveContent(db, `${documentId}:comments`, textDoc('a comment'));
  const { times, nextRound } = await refusing(documentId, ['content']);
  expect(times()).toBe(1);

  await nextRound();
  expect(times()).toBe(2);
});
