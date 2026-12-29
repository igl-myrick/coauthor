import 'fake-indexeddb/auto';
import { CONTENT_FIELD } from '@coauthor/editor';
import { uuidv7 } from '@coauthor/shared';
import { clearPersistence, contentKey, replaceContent } from '@coauthor/editor/persistence';
import type { LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { testDatabase } from '../test/render-app';
import { openContentSession } from './content-session';

let db: LocalDatabase;

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await db.delete();
});

function writeParagraph(doc: Y.Doc, text: string) {
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(CONTENT_FIELD).insert(0, [paragraph]);
}

const fragmentJson = (doc: Y.Doc) => doc.getXmlFragment(CONTENT_FIELD).toJSON();

test('restores what an earlier session wrote', async () => {
  const documentId = uuidv7();
  const first = openContentSession(db, documentId);
  await first.loaded;
  writeParagraph(first.doc, 'Hello');
  const written = fragmentJson(first.doc);
  first.close();

  const second = openContentSession(db, documentId);
  await second.loaded;
  expect(fragmentJson(second.doc)).toBe(written);
  second.close();
});

test('close is idempotent', async () => {
  const session = openContentSession(db, uuidv7());
  await session.loaded;
  session.close();
  expect(() => {
    session.close();
  }).not.toThrow();
});

test('closing before load rejects loaded without an unhandled rejection', async () => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  try {
    const session = openContentSession(db, uuidv7());
    session.close();
    await expect(session.loaded).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});

test('close destroys the doc and keeps what was written', async () => {
  const documentId = uuidv7();
  const session = openContentSession(db, documentId);
  await session.loaded;
  writeParagraph(session.doc, 'Kept');
  session.close();
  expect(session.doc.isDestroyed).toBe(true);

  const next = openContentSession(db, documentId);
  await next.loaded;
  expect(next.doc.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('Kept');
  next.close();
});

test("keeps a document's comments apart from its content, and clears them with it", async () => {
  const documentId = uuidv7();
  const content = openContentSession(db, documentId);
  const comments = openContentSession(db, documentId, 'comments');
  await Promise.all([content.loaded, comments.loaded]);
  writeParagraph(content.doc, 'Content');
  comments.doc.getMap('threads').set('a', 'comment');
  content.close();
  comments.close();

  const reopened = openContentSession(db, documentId, 'comments');
  await reopened.loaded;
  expect(reopened.doc.getMap('threads').toJSON()).toEqual({ a: 'comment' });
  expect(fragmentJson(reopened.doc)).toBe('');
  reopened.close();

  await db.transaction('rw', db.tables, () => clearPersistence(db, documentId));
  const cleared = openContentSession(db, documentId, 'comments');
  await cleared.loaded;
  expect(cleared.doc.getMap('threads').size).toBe(0);
  cleared.close();
});

test('tells its owner when its content is replaced', async () => {
  const documentId = uuidv7();
  const session = openContentSession(db, documentId);
  await session.loaded;
  expect(session.replacement).toBe(0);
  const replaced = vi.fn();
  const unsubscribed = vi.fn();
  session.onReplaced(replaced);
  session.onReplaced(unsubscribed)();

  await replaceContent(db, contentKey(documentId, 'content'), new Y.Doc());

  await vi.waitFor(() => {
    expect(replaced).toHaveBeenCalledOnce();
  });
  expect(unsubscribed).not.toHaveBeenCalled();
  session.close();
  const reopened = openContentSession(db, documentId);
  await reopened.loaded;
  expect(reopened.replacement).toBe(1);
  reopened.close();
});
