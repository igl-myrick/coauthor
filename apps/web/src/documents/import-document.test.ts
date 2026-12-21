import 'fake-indexeddb/auto';
import { CONTENT_FIELD } from '@coauthor/editor';
import { attachPersistence } from '@coauthor/editor/persistence';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { testDatabase } from '../test/render-app';
import { ImportError, importDocument } from './import-document';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

const htmlFile = (html: string, name = 'notes.html') =>
  new File([html], name, { type: 'text/html' });

async function failureOf(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof ImportError)) throw new Error('expected an ImportError');
  return error.message;
}

async function nothingCreated() {
  expect(await db.documents.count()).toBe(0);
  expect(await db.outbox.count()).toBe(0);
}

test('creates one document with its content', async () => {
  const { documentId, dropped } = await importDocument(
    db,
    htmlFile('<html><head><title>Plan</title></head><body><p>Hello</p><img src="x"></body></html>'),
  );
  expect(dropped).toEqual(['image']);
  const rows = await db.documents.toArray();
  expect(rows.map((row) => [row.id, row.title])).toEqual([[documentId, 'Plan']]);
  const doc = new Y.Doc();
  const persistence = attachPersistence(db, doc, documentId);
  await persistence.whenSynced;
  expect(doc.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('Hello');
  await persistence.detach();
});

test('works offline: only a document.create waits to be sent', async () => {
  await importDocument(db, htmlFile('<html><body><p>x</p></body></html>'));
  expect((await db.outbox.toArray()).map((entry) => entry.op)).toEqual(['document.create']);
});

test('refuses a non-HTML file', async () => {
  expect(await failureOf(importDocument(db, htmlFile('PK\u0003\u0004zip', 'a.zip')))).toBe(
    'Choose an .html file',
  );
  await nothingCreated();
});

test('refuses a file over 10 MB', async () => {
  const big = htmlFile(`<html><body>${'x'.repeat(10 * 1024 * 1024)}</body></html>`);
  expect(await failureOf(importDocument(db, big))).toBe('That file is too large to import.');
  await nothingCreated();
});

test('a failed write creates nothing', async () => {
  vi.spyOn(db.accessGrants, 'add').mockRejectedValue(new Error('QuotaExceededError'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  expect(await failureOf(importDocument(db, htmlFile('<html><body><p>x</p></body></html>')))).toBe(
    "Couldn't import on this device.",
  );
  await nothingCreated();
});
