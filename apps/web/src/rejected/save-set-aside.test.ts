import 'fake-indexeddb/auto';
import { CONTENT_FIELD } from '@coauthor/editor';
import { attachPersistence } from '@coauthor/editor/persistence';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { CopyRefusedError } from '../editor/make-copy';
import { fakeSupabase } from '../test/fake-supabase';
import { testDatabase } from '../test/render-app';
import { copyHolding, putRefusedEdits } from '../test/seed';
import { saveAsNewDocument } from './save-set-aside';

let db: LocalDatabase;
const documentId = uuidv7();

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

function answering(data: unknown, error: unknown = null) {
  const supabase = fakeSupabase();
  supabase.rpc.mockResolvedValue({ data, error } as never);
  return supabase;
}

const kept = () => putRefusedEdits(db, documentId, { copy: copyHolding('my edits') });

test('creates a document with the copy, and the record goes', async () => {
  const supabase = answering(true);
  const destroy = vi.spyOn(Y.Doc.prototype, 'destroy');
  const edits = await kept();

  const id = await saveAsNewDocument({ db, supabase: supabase.client, edits, title: 'Plan' });

  expect(supabase.rpc).toHaveBeenCalledExactlyOnceWith('authorize_copy', {
    p_source_id: documentId,
  });
  expect(await db.documents.toArray()).toMatchObject([{ id, title: 'Copy of Plan' }]);
  expect(await db.refusedEdits.count()).toBe(0);
  // The decoded copy, at least.
  expect(destroy).toHaveBeenCalled();
  const doc = new Y.Doc();
  const handle = attachPersistence(db, doc, id!);
  await handle.whenSynced;
  expect(doc.getXmlFragment(CONTENT_FIELD).toJSON()).toBe('<paragraph>my edits</paragraph>');
  await handle.detach();
});

test('the same copy saved twice at once makes one document', async () => {
  const { client } = answering(true);
  const edits = await kept();
  const save = () => saveAsNewDocument({ db, supabase: client, edits, title: 'Plan' });

  const ids = await Promise.all([save(), save()]);

  expect(ids.filter((id) => id !== null)).toHaveLength(1);
  expect(await db.documents.count()).toBe(1);
});

test('refused, it creates nothing and keeps the copy', async () => {
  const edits = await kept();
  await expect(
    saveAsNewDocument({ db, supabase: answering(false).client, edits, title: 'Plan' }),
  ).rejects.toBeInstanceOf(CopyRefusedError);
  expect(await db.documents.count()).toBe(0);
  expect(await db.refusedEdits.count()).toBe(1);
});

test('when saving on this device fails, it keeps the copy and lets go of the content', async () => {
  const edits = await kept();
  const failure = new Error('full');
  vi.spyOn(db.documents, 'add').mockRejectedValue(failure);
  vi.spyOn(db.documents, 'put').mockRejectedValue(failure);
  const destroy = vi.spyOn(Y.Doc.prototype, 'destroy');
  await expect(
    saveAsNewDocument({ db, supabase: answering(true).client, edits, title: 'Plan' }),
  ).rejects.toThrow('full');
  expect(destroy).toHaveBeenCalled();
  expect(await db.refusedEdits.count()).toBe(1);
});
