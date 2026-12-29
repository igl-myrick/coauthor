// Saves against local Supabase. Each Y.Doc stands for one server's open copy of the document.
import { documentName } from '@coauthor/shared';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { asCollabServer } from './server-role';
import { fetchState, mergeAndStore } from './storage';
import {
  adminSql,
  createSignedInUser,
  purgeDocument,
  seedDocument,
  serverDatabaseUrl,
} from './test/local';

const sql = postgres(serverDatabaseUrl, { max: 3, onnotice: () => {} });
let ownerId: string;

beforeAll(async () => {
  ownerId = (await createSignedInUser()).id;
});

afterAll(async () => {
  // Not for long: a test that failed may have left a save waiting.
  await sql.end({ timeout: 1 });
});

const text = (doc: Y.Doc) => doc.getText('t').toJSON();

/** A server's copy of a document, holding `state` if given, with `insert` typed at the start. */
function copy(insert: string, state?: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  if (state !== undefined) Y.applyUpdate(doc, state);
  if (insert !== '') doc.getText('t').insert(0, insert);
  return doc;
}

const save = (name: string, doc: Y.Doc) =>
  asCollabServer(sql, (tx) => mergeAndStore(tx, name, doc));

async function storedText(name: string): Promise<string> {
  const state = await asCollabServer(sql, (tx) => fetchState(tx, name));
  return state === null ? '' : text(copy('', state));
}

/** A save that has merged and stored, but commits only once `commit` is called. */
function heldSave(name: string, doc: Y.Doc, silentLimitMs?: number) {
  let commit = () => {};
  const committed = new Promise<void>((resolve) => (commit = resolve));
  let stored = () => {};
  const holding = new Promise<void>((resolve) => (stored = resolve));
  const done = asCollabServer(sql, async (tx) => {
    await mergeAndStore(tx, name, doc, silentLimitMs);
    stored();
    await committed;
  });
  // Handled by whoever awaits `done`, which may be later than it fails.
  done.catch(() => {});
  return { holding, commit, done };
}

it('keeps what another server saved, and brings it into the document', async () => {
  const name = documentName(await seedDocument(ownerId), 'content');
  const ana = copy('ANA ');
  const ben = copy('BEN ');
  await save(name, ana);
  await save(name, ben);
  expect(await storedText(name)).toBe(text(ben));
  expect(text(ben)).toContain('ANA');
  expect(text(ben)).toContain('BEN');
});

it('two saves at once of a document with nothing stored are both kept', async () => {
  const name = documentName(await seedDocument(ownerId), 'content');
  const first = heldSave(name, copy('ANA '));
  try {
    await first.holding;
    let pid = 0;
    const second = asCollabServer(sql, async (tx) => {
      const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
      pid = row!.pid;
      await mergeAndStore(tx, name, copy('BEN '));
    });
    await vi.waitFor(async () => {
      const [row] = await adminSql<{ blocked: boolean }[]>`
        select cardinality(pg_blocking_pids(${pid})) > 0 as blocked`;
      expect(row?.blocked).toBe(true);
    });
    first.commit();
    await Promise.all([first.done, second]);
  } finally {
    first.commit();
  }
  expect(await storedText(name)).toContain('ANA');
  expect(await storedText(name)).toContain('BEN');
});

it('a deletion another server saved stays deleted', async () => {
  const name = documentName(await seedDocument(ownerId), 'content');
  const start = Y.encodeStateAsUpdate(copy('keep gone'));
  const ana = copy('', start);
  const ben = copy('', start);
  await save(name, copy('', start));
  ana.getText('t').delete('keep'.length, ' gone'.length);
  await save(name, ana);
  ben.getText('t').insert(0, 'BEN ');
  await save(name, ben);
  expect(await storedText(name)).toBe('BEN keep');
  expect(text(ben)).toBe('BEN keep');
});

it('a server that goes silent while saving loses its lock', async () => {
  const name = documentName(await seedDocument(ownerId), 'content');
  // Long enough that a slow machine doesn't end it between its own queries.
  const silent = heldSave(name, copy('ANA '), 1000);
  try {
    // Or its error, if it fails before then.
    await Promise.race([silent.holding, silent.done]);
    await save(name, copy('BEN '));
    expect(await storedText(name)).toBe('BEN ');
  } finally {
    silent.commit();
  }
  await expect(silent.done).rejects.toThrow();
}, 5000);

it('writes nothing for a purged document', async () => {
  const documentId = await seedDocument(ownerId);
  const name = documentName(documentId, 'content');
  const doc = copy('before');
  await save(name, doc);
  await purgeDocument(documentId);
  doc.getText('t').insert(0, 'after ');
  await save(name, doc);
  const [row] = await adminSql<{ n: number }[]>`
    select count(*)::int as n from public.document_content where document_id = ${documentId}`;
  expect(row?.n).toBe(0);
});

it('ignores a name that is not a document', async () => {
  await expect(save('other', copy('x'))).resolves.toBeUndefined();
});
