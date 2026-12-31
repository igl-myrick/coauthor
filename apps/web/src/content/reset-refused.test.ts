// One reset of a doc whose edits the server refused (refused edits design, §2).
import 'fake-indexeddb/auto';
import { CONTENT_FIELD, decodeCopy } from '@coauthor/editor';
import {
  addReply,
  anchorFor,
  createThread,
  deleteComment,
  quoteOf,
  readThreads,
  type Anchor,
} from '@coauthor/editor/comments';
import { contentKey, contentStamp, waitingContent } from '@coauthor/editor/persistence';
import { device, type Device } from '@coauthor/editor/testing';
import { uuidv7, type DocumentKind, type Uuid } from '@coauthor/shared';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { afterEach, beforeEach, expect, test, vi, type MockInstance } from 'vitest';
import * as Y from 'yjs';
import { openContentSession, type ContentSession } from '../editor/content-session';
import { testDatabase } from '../test/render-app';
import { putDocument, putGrant } from '../test/seed';
import { resetRefused } from './reset-refused';

let db: LocalDatabase;
let userId: Uuid;
let documentId: Uuid;
let warn: MockInstance<typeof console.warn>;
const cleanups: (() => void)[] = [];

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  documentId = (await putDocument(db)).id;
  await putGrant(db, documentId, userId, 'viewer');
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
  await db.delete();
});

/** An editor of its own, to write with. */
function editing(content?: string): Device {
  const opened = device(content === undefined ? {} : { content });
  cleanups.push(() => {
    opened.destroy();
  });
  return opened;
}

const send = (from: Y.Doc, to: Y.Doc) => {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
};

const type = (on: Device, after: string, text: string) =>
  on.editor.commands.insertContentAt(on.find(after).to, text);

async function open(kind: DocumentKind = 'content', on = db): Promise<ContentSession> {
  const session = openContentSession(on, documentId, kind);
  cleanups.push(() => {
    session.close();
  });
  await session.loaded;
  return session;
}

/** Puts what `from` has in the session, and resolves once it is saved. */
async function save(from: Y.Doc, session: ContentSession, kind: DocumentKind = 'content') {
  const stamp = () => contentStamp(db, contentKey(documentId, kind));
  const before = await stamp();
  send(from, session.doc);
  await vi.waitFor(async () => {
    expect((await stamp()).lastOwn).toBeGreaterThan(before.lastOwn);
  });
}

/** "one" on the server, and this device's editor and session with it and what `edit` does. */
async function withEdit(edit: (ben: Device) => unknown) {
  const server = editing('<p>one</p>');
  const ben = editing();
  send(server.content, ben.content);
  edit(ben);
  const session = await open();
  await save(ben.content, session);
  return { server, ben, session };
}

const refusedWords = () => withEdit((ben) => type(ben, 'one', ' refused'));

/** What a fetch gives: a doc of the caller's own. */
function fetched(server: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  send(server, doc);
  return doc;
}

const shown = (doc: Y.Doc) => doc.getXmlFragment(CONTENT_FIELD).toJSON();

/** The content stored now, as a doc opened now shows it. */
async function stored(): Promise<string> {
  const session = await open();
  const content = shown(session.doc);
  session.close();
  return content;
}

const setRole = async (role: 'editor' | 'commenter' | 'viewer') => {
  await db.accessGrants.clear();
  await putGrant(db, documentId, userId, role);
};

type Options = Parameters<typeof resetRefused>[0];

function reset(
  session: ContentSession,
  server: Y.Doc,
  options: Partial<Options> = {},
): ReturnType<typeof resetRefused> {
  return resetRefused({
    db,
    userId,
    documentId,
    kind: 'content',
    session,
    comments: null,
    isOutdated: () => false,
    fetchServer: () => Promise.resolve(fetched(server)),
    unsavedElsewhere: () => Promise.resolve(false),
    saveUnsaved: () => Promise.resolve(true),
    ...options,
  });
}

/** Runs `work` and expects the stored content and the records to be as they were. */
async function expectUnchanged(work: () => Promise<void>): Promise<void> {
  const before = { content: await stored(), stamp: await contentStamp(db, documentId) };
  await work();
  expect({ content: await stored(), stamp: await contentStamp(db, documentId) }).toEqual(before);
  expect(await db.refusedEdits.count()).toBe(0);
}

test('sets content edits aside and resets', async () => {
  const { server, session } = await refusedWords();
  type(server, 'one', ' since');
  const replaced = vi.fn();
  session.onReplaced(replaced);

  expect(await reset(session, server.content)).toBe('reset');

  expect(await stored()).toBe(shown(server.content));
  expect(await waitingContent(db)).toEqual([]);
  await vi.waitFor(() => {
    expect(replaced).toHaveBeenCalledOnce();
  });
  const records = await db.refusedEdits.toArray();
  expect(records).toMatchObject([{ documentId, kind: 'content', role: 'viewer', comments: 0 }]);
  const copy = shown(decodeCopy(records[0]?.copy ?? new Uint8Array()));
  expect(copy).toContain('refused');
  expect(copy).toContain('since');
  expect(warn).not.toHaveBeenCalled();
});

test('typed and undone leaves no notice', async () => {
  const { server, session } = await withEdit((ben) => {
    type(ben, 'one', ' refused');
    ben.editor.commands.deleteRange(ben.find(' refused'));
  });

  expect(await reset(session, server.content)).toBe('reset');

  expect(await db.refusedEdits.count()).toBe(0);
  expect((await contentStamp(db, documentId)).replacement).toBe(1);
  expect(await waitingContent(db)).toEqual([]);
});

test('bold alone is kept', async () => {
  const { server, session } = await withEdit((ben) =>
    ben.editor.chain().setTextSelection(ben.find('one')).setBold().run(),
  );

  expect(await reset(session, server.content)).toBe('reset');

  expect(await db.refusedEdits.count()).toBe(1);
  expect(await stored()).toBe(shown(server.content));
});

/** A thread by this user on nothing in particular. */
const thread = (on: Y.Doc, id: string) =>
  createThread(on, {
    id,
    commentId: `${id}-first`,
    authorId: userId,
    body: 'Hello',
    anchor: [1, 0, 1],
    quote: 'a',
  });

test('refused comments are counted', async () => {
  const server = new Y.Doc();
  thread(server, 'old');
  const local = fetched(server);
  thread(local, 'new');
  addReply(local, 'old', { id: 'reply', authorId: userId, body: 'Second' });
  const session = await open('comments');
  await save(local, session, 'comments');

  // Being outdated is about the content alone.
  const outcome = await reset(session, server, { kind: 'comments', isOutdated: () => true });

  expect(outcome).toBe('reset');
  expect(await db.refusedEdits.toArray()).toMatchObject([
    { documentId, kind: 'comments', comments: 2, copy: null },
  ]);
  const reopened = await open('comments');
  expect(readThreads(reopened.doc)).toEqual(readThreads(server));
});

test('comments that show the same leave no notice', async () => {
  const server = new Y.Doc();
  const local = new Y.Doc();
  thread(local, 'new');
  deleteComment(local, 'new', 'new-first');
  const session = await open('comments');
  await save(local, session, 'comments');

  expect(await reset(session, server, { kind: 'comments' })).toBe('reset');

  expect(await db.refusedEdits.count()).toBe(0);
});

test('an outdated app never resets', async () => {
  const { server, session } = await refusedWords();
  const fetchServer = vi.fn(() => Promise.resolve(fetched(server.content)));

  await expectUnchanged(async () => {
    expect(await reset(session, server.content, { isOutdated: () => true, fetchServer })).toBe(
      'not-now',
    );
  });
  expect(fetchServer).not.toHaveBeenCalled();
});

test('outdated learned during the fetch', async () => {
  const { server, session } = await refusedWords();
  let outdated = false;
  const fetchServer = () => {
    outdated = true;
    return Promise.resolve(fetched(server.content));
  };

  await expectUnchanged(async () => {
    expect(await reset(session, server.content, { isOutdated: () => outdated, fetchServer })).toBe(
      'not-now',
    );
  });
});

test.each(['editor', 'owner'] as const)(
  'a role that can still write never resets: %s',
  async (role) => {
    const { server, session } = await refusedWords();
    await db.accessGrants.clear();
    await putGrant(db, documentId, userId, role);
    const fetchServer = vi.fn(() => Promise.resolve(fetched(server.content)));

    await expectUnchanged(async () => {
      expect(await reset(session, server.content, { fetchServer })).toBe('not-now');
    });
    expect(fetchServer).not.toHaveBeenCalled();
  },
);

test('nothing the server lacks', async () => {
  const { server, ben, session } = await refusedWords();
  send(ben.content, server.content);
  type(server, 'refused', ' since');

  await expectUnchanged(async () => {
    expect(await reset(session, server.content)).toBe('not-now');
  });
});

test('no server version', async () => {
  const { server, session } = await refusedWords();

  await expectUnchanged(async () => {
    expect(await reset(session, server.content, { fetchServer: () => Promise.resolve(null) })).toBe(
      'failed',
    );
  });
});

test('a failed fetch', async () => {
  const { server, session } = await refusedWords();

  await expectUnchanged(async () => {
    expect(
      await reset(session, server.content, { fetchServer: () => Promise.reject(new Error('no')) }),
    ).toBe('failed');
  });
  expect(warn).toHaveBeenCalledOnce();
});

test('a failed write', async () => {
  const { server, session } = await refusedWords();
  db.refusedEdits.hook('creating', () => {
    throw new Error('full');
  });

  await expectUnchanged(async () => {
    expect(await reset(session, server.content)).toBe('failed');
  });
  expect(warn).toHaveBeenCalledOnce();
});

test("content this app can't read", async () => {
  const { server, session } = await refusedWords();
  const local = fetched(session.doc);
  local.getXmlFragment(CONTENT_FIELD).push([new Y.XmlElement('futureBlock')]);
  await save(local, session);

  await expectUnchanged(async () => {
    expect(await reset(session, server.content)).toBe('not-now');
  });
});

test('an edit saved during the fetch', async () => {
  const { server, ben, session } = await refusedWords();
  const fetchServer = async () => {
    type(ben, 'refused', ' later');
    await save(ben.content, session);
    return fetched(server.content);
  };

  expect(await reset(session, server.content, { fetchServer })).toBe('failed');

  expect(await stored()).toContain('refused later');
  expect(await db.refusedEdits.count()).toBe(0);
  expect(warn).toHaveBeenCalledOnce();
});

/** The session as it is before what another tab saved reaches its doc: it only has `doc`. */
function behind(session: ContentSession, doc: Y.Doc): ContentSession {
  cleanups.push(() => {
    doc.destroy();
  });
  return { ...session, doc };
}

test("an edit another tab saved is set aside, with this one's own", async () => {
  const { server, session } = await refusedWords();
  const own = editing();
  send(server.content, own.content);
  type(own, 'one', ' unsaved');

  expect(await reset(behind(session, own.content), server.content)).toBe('reset');

  const [record] = await db.refusedEdits.toArray();
  const copy = shown(decodeCopy(record?.copy ?? new Uint8Array()));
  expect(copy).toContain('refused');
  expect(copy).toContain('unsaved');
  expect(await stored()).toBe(shown(server.content));
});

test('a comment another tab saved is counted', async () => {
  const server = new Y.Doc();
  thread(server, 'old');
  const local = fetched(server);
  thread(local, 'new');
  const session = await open('comments');
  await save(local, session, 'comments');

  const outcome = await reset(behind(session, fetched(server)), server, { kind: 'comments' });

  expect(outcome).toBe('reset');
  expect(await db.refusedEdits.toArray()).toMatchObject([{ kind: 'comments', comments: 1 }]);
});

test('an edit not saved yet when the reset starts stops it once it is', async () => {
  const { server, ben, session } = await refusedWords();
  type(ben, 'refused', ' later');
  // In the doc now, and saved only once the reset has read what is stored.
  let letSave = () => {};
  const maySave = new Promise<void>((resolve) => (letSave = resolve));
  const rows = db.table('$contents.doc_updates');
  const add = rows.add.bind(rows);
  const held = vi
    .spyOn(rows, 'add')
    .mockImplementation(((row: unknown) => maySave.then(() => add(row))) as never);
  send(ben.content, session.doc);
  expect(held).toHaveBeenCalledOnce();
  const before = await contentStamp(db, documentId);
  const fetchServer = async () => {
    letSave();
    await vi.waitFor(async () => {
      expect((await contentStamp(db, documentId)).lastOwn).toBeGreaterThan(before.lastOwn);
    });
    return fetched(server.content);
  };

  expect(await reset(session, server.content, { fetchServer })).toBe('failed');
  expect(await stored()).toContain('refused later');
  // The next try takes it along.
  expect(await reset(session, server.content)).toBe('reset');
  const [record] = await db.refusedEdits.toArray();
  expect(shown(decodeCopy(record?.copy ?? new Uint8Array()))).toContain('refused later');
});

test('waits while another tab has edits it could not save', async () => {
  const { server, session } = await refusedWords();
  const fetchServer = vi.fn(() => Promise.resolve(fetched(server.content)));
  const unsavedElsewhere = () => Promise.resolve(true);
  await expectUnchanged(async () => {
    expect(await reset(session, server.content, { fetchServer, unsavedElsewhere })).toBe('failed');
  });
  expect(fetchServer).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

test("stops when another tab can't save an edit during the fetch", async () => {
  const { server, session } = await refusedWords();
  let elsewhere = false;
  await expectUnchanged(async () => {
    const outcome = await reset(session, server.content, {
      unsavedElsewhere: () => Promise.resolve(elsewhere),
      fetchServer: () => {
        elsewhere = true;
        return Promise.resolve(fetched(server.content));
      },
    });
    expect(outcome).toBe('failed');
  });
  expect(warn).not.toHaveBeenCalled();
});

test.each(['commenter', 'viewer'] as const)(
  "as a %s, waits while edits can't be saved on the device",
  async (role) => {
    await setRole(role);
    const { server, session } = await refusedWords();
    const fetchServer = vi.fn(() => Promise.resolve(fetched(server.content)));
    const unsavedElsewhere = vi.fn(() => Promise.resolve(false));
    const saveUnsaved = () => Promise.resolve(false);
    await expectUnchanged(async () => {
      const options = { fetchServer, unsavedElsewhere, saveUnsaved };
      expect(await reset(session, server.content, options)).toBe('failed');
    });
    expect(fetchServer).not.toHaveBeenCalled();
    // Waiting for others first, two such tabs would wait for each other forever.
    expect(unsavedElsewhere).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  },
);

test('what is saved only for the reset is set aside too', async () => {
  const { server, ben, session } = await refusedWords();
  const own = editing();
  send(ben.content, own.content);
  // This session lacks it, as if it were another tab's, so the copy can only have it from the device.
  const saveUnsaved = vi.fn(async () => {
    if (saveUnsaved.mock.calls.length > 1) return true;
    type(own, 'refused', ' late');
    await save(own.content, await open());
    return true;
  });

  const seen = behind(session, fetched(ben.content));
  expect(await reset(seen, server.content, { saveUnsaved })).toBe('reset');
  const [record] = await db.refusedEdits.toArray();
  expect(shown(decodeCopy(record?.copy ?? new Uint8Array()))).toContain('refused late');
});

test("stops when an edit made during the fetch can't be saved", async () => {
  const { server, session } = await refusedWords();
  let room = true;
  await expectUnchanged(async () => {
    const outcome = await reset(session, server.content, {
      saveUnsaved: () => Promise.resolve(room),
      fetchServer: () => {
        room = false;
        return Promise.resolve(fetched(server.content));
      },
    });
    expect(outcome).toBe('failed');
  });
});

/** Exclusive Web Locks: one request after another, whatever their names. */
function queueLocks() {
  const names: string[] = [];
  let last: Promise<unknown> = Promise.resolve();
  const request = (name: string, callback: () => Promise<unknown>) => {
    names.push(name);
    last = last.then(callback);
    return last;
  };
  return { names, locks: { request } as Pick<LockManager, 'request'> };
}

test.each([
  ['with Web Locks', true, 'not-now'],
  ['without', false, 'failed'],
] as const)('two at once, %s', async (_, locked, second) => {
  const { server, session } = await refusedWords();
  const otherDb = testDatabase(db.name);
  cleanups.push(() => {
    otherDb.close();
  });
  const otherSession = await open('content', otherDb);
  expect(shown(otherSession.doc)).toBe(shown(session.doc));
  const { names, locks } = queueLocks();
  const options = locked ? { locks } : {};

  const outcomes = await Promise.all([
    reset(session, server.content, options),
    reset(otherSession, server.content, { ...options, db: otherDb }),
  ]);

  expect([...outcomes].sort()).toEqual(['reset', second].sort());
  expect(await db.refusedEdits.count()).toBe(1);
  expect((await contentStamp(db, documentId)).replacement).toBe(1);
  const name = `coauthor-reset:${db.name}:${documentId}:content`;
  expect(names).toEqual(locked ? [name, name] : []);
});

/** A comments doc with a thread by this user on "one refused", and its anchor. */
function commentOnRefused(ben: Device): { comments: Y.Doc; anchor: Anchor } {
  const range = ben.find('one refused');
  const anchor = anchorFor(ben.editor.state, range);
  if (anchor === null) throw new Error('no anchor');
  const comments = new Y.Doc();
  createThread(comments, {
    id: 'thread',
    commentId: 'first',
    authorId: userId,
    body: 'About this',
    anchor,
    quote: quoteOf(ben.editor.state.doc, range),
  });
  return { comments, anchor };
}

test.each([true, false])('threads on refused text are settled first: %s', async (given) => {
  await setRole('commenter');
  const { server, ben, session } = await refusedWords();
  const { comments, anchor } = commentOnRefused(ben);
  const order: string[] = [];
  comments.on('update', () => order.push('settled'));
  session.onReplaced(() => order.push('replaced'));

  const outcome = await reset(session, server.content, { comments: given ? comments : null });

  expect(outcome).toBe('reset');
  const kept = anchorFor(server.editor.state, server.find('one'));
  expect(readThreads(comments)[0]?.anchor).toEqual(given ? kept : anchor);
  await vi.waitFor(() => {
    expect(order).toEqual(given ? ['settled', 'replaced'] : ['replaced']);
  });
});

test('a write that fails after threads were settled puts them back', async () => {
  await setRole('commenter');
  const { server, ben, session } = await refusedWords();
  const { comments, anchor } = commentOnRefused(ben);
  db.refusedEdits.hook('creating', () => {
    throw new Error('full');
  });
  let updates = 0;
  comments.on('update', () => (updates += 1));

  await expectUnchanged(async () => {
    expect(await reset(session, server.content, { comments })).toBe('failed');
  });

  // Settled, and put back.
  expect(updates).toBe(2);
  expect(readThreads(comments)[0]?.anchor).toEqual(anchor);
});

test.each<[string, () => Promise<unknown>]>([
  ['the role is raised', () => setRole('editor')],
  [
    'the document goes to Trash',
    () => db.documents.update(documentId, { deletedAt: '2026-12-02T09:00:00.000Z' }),
  ],
])('nothing changes if %s during the fetch', async (_, happen) => {
  await setRole('commenter');
  const { server, ben, session } = await refusedWords();
  const { comments } = commentOnRefused(ben);
  const touched = vi.fn();
  comments.on('update', touched);
  const fetchServer = async () => {
    await happen();
    return fetched(server.content);
  };

  await expectUnchanged(async () => {
    expect(await reset(session, server.content, { comments, fetchServer })).toBe('failed');
  });

  expect(touched).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledOnce();
});

test('threads are left alone when the user may not comment either', async () => {
  const { server, ben, session } = await refusedWords();
  const { comments } = commentOnRefused(ben);
  const touched = vi.fn();
  comments.on('update', touched);

  expect(await reset(session, server.content, { comments })).toBe('reset');

  expect(touched).not.toHaveBeenCalled();
});

test('whether the user may comment is read after the fetch', async () => {
  await setRole('commenter');
  const { server, ben, session } = await refusedWords();
  const { comments } = commentOnRefused(ben);
  const touched = vi.fn();
  comments.on('update', touched);
  const fetchServer = async () => {
    await setRole('viewer');
    return fetched(server.content);
  };

  expect(await reset(session, server.content, { comments, fetchServer })).toBe('reset');

  expect(touched).not.toHaveBeenCalled();
});

test('an edit saved during the fetch leaves threads alone', async () => {
  await setRole('commenter');
  const { server, ben, session } = await refusedWords();
  const { comments } = commentOnRefused(ben);
  const touched = vi.fn();
  comments.on('update', touched);
  const fetchServer = async () => {
    type(ben, 'refused', ' later');
    await save(ben.content, session);
    return fetched(server.content);
  };

  expect(await reset(session, server.content, { comments, fetchServer })).toBe('failed');

  expect(touched).not.toHaveBeenCalled();
});

test('an edit made during the fetch that cannot be saved stops the reset', async () => {
  const { server, session } = await refusedWords();
  const fetchServer = () => {
    vi.spyOn(db.table('$contents.doc_updates'), 'add').mockReturnValue(
      Promise.reject(new Error('full')) as never,
    );
    // As the editor makes it: in the doc itself.
    session.doc.getXmlFragment(CONTENT_FIELD).push([new Y.XmlElement('paragraph')]);
    return Promise.resolve(fetched(server.content));
  };

  expect(await reset(session, server.content, { fetchServer })).toBe('failed');

  expect((await contentStamp(db, documentId)).replacement).toBe(0);
  expect(await db.refusedEdits.count()).toBe(0);
  expect(session.doc.isDestroyed).toBe(false);
});

test("others' typing that arrives after the server's version doesn't stop the reset", async () => {
  const { server, session } = await refusedWords();
  // Only its class says that a change came from the server.
  const provider = Object.create(HocuspocusProvider.prototype) as HocuspocusProvider;
  const fetchServer = () => {
    const doc = fetched(server.content);
    type(server, 'one', ' since');
    Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(server.content), provider);
    expect(shown(session.doc)).toContain('since');
    return Promise.resolve(doc);
  };

  expect(await reset(session, server.content, { fetchServer })).toBe('reset');

  expect(await db.refusedEdits.count()).toBe(1);
});

test('leaves none of the docs it made open', async () => {
  const { server, session } = await refusedWords();
  const docs: Y.Doc[] = [];
  const fetchServer = () => {
    const doc = fetched(server.content);
    docs.push(doc);
    return Promise.resolve(doc);
  };

  await reset(session, server.content, { isOutdated: () => docs.length > 0, fetchServer });
  await reset(session, server.content, { fetchServer });

  expect(docs.map((doc) => doc.isDestroyed)).toEqual([true, true]);
  expect(session.doc.isDestroyed).toBe(false);
});
