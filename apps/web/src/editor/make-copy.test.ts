import 'fake-indexeddb/auto';
import { CONTENT_FIELD } from '@coauthor/editor';
import { attachPersistence } from '@coauthor/editor/persistence';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, createLocalDatabase, type LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { fakeSupabase } from '../test/fake-supabase';
import { copyTitle, CopyRefusedError, CopySaveError, makeCopy } from './make-copy';

let db: LocalDatabase;
const sourceId = uuidv7();

beforeEach(async () => {
  db = createLocalDatabase(`make-copy-${uuidv7()}`);
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

/** A content doc holding one paragraph of `text`. */
function contentHolding(text: string): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(CONTENT_FIELD).insert(0, [paragraph]);
  return doc;
}

const xml = (doc: Y.Doc) => doc.getXmlFragment(CONTENT_FIELD).toJSON();

function answering(data: unknown, error: unknown = null) {
  const supabase = fakeSupabase();
  supabase.rpc.mockResolvedValue({ data, error } as never);
  return supabase;
}

test('copyTitle', () => {
  expect(copyTitle('Plan')).toBe('Copy of Plan');
  expect(copyTitle('  ')).toBe('Copy of Untitled document');
});

test('copyTitle cuts at 500 characters, on a code point', () => {
  // "Copy of " is 8 characters.
  expect([...copyTitle('a'.repeat(491) + '😀')]).toHaveLength(500);
  expect(copyTitle('a'.repeat(491) + '😀').endsWith('😀')).toBe(true);
  expect(copyTitle('a'.repeat(492) + '😀')).toBe('Copy of ' + 'a'.repeat(492));
});

test('copyTitle drops a joined emoji whole', () => {
  // 8 + 489 + 5 code points: the family would end at 502.
  expect(copyTitle('x'.repeat(489) + '👨‍👩‍👧')).toBe('Copy of ' + 'x'.repeat(489));
});

test("makes a copy with the source's content", async () => {
  const supabase = answering(true);
  const source = contentHolding('hello');

  const id = await makeCopy({ db, supabase: supabase.client, sourceId, title: 'Plan', source });

  expect(supabase.rpc).toHaveBeenCalledWith('authorize_copy', { p_source_id: sourceId });
  expect(await db.documents.get(id)).toMatchObject({ title: 'Copy of Plan', allowCopies: true });
  const copy = new Y.Doc();
  const handle = attachPersistence(db, copy, id);
  await handle.whenSynced;
  await handle.detach();
  expect(xml(copy)).toBe(xml(source));
});

test('creates nothing when refused', async () => {
  await expect(
    makeCopy({
      db,
      supabase: answering(false).client,
      sourceId,
      title: 'Plan',
      source: contentHolding('hello'),
    }),
  ).rejects.toBeInstanceOf(CopyRefusedError);
  expect(await db.documents.count()).toBe(0);
  expect(await db.contents.count()).toBe(0);
});

test('creates nothing when the call fails', async () => {
  const failure = new Error('Failed to fetch');
  await expect(
    makeCopy({
      db,
      supabase: answering(null, failure).client,
      sourceId,
      title: 'Plan',
      source: contentHolding('hello'),
    }),
  ).rejects.toBe(failure);
  expect(await db.documents.count()).toBe(0);
});

test("a failure on this device isn't taken for the connection's", async () => {
  db.close();
  await expect(
    makeCopy({
      db,
      supabase: answering(true).client,
      sourceId,
      title: 'Plan',
      source: contentHolding('hello'),
    }),
  ).rejects.toBeInstanceOf(CopySaveError);
});
