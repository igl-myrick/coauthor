import { randomUUID } from 'node:crypto';
import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkAccess } from './access';
import { asCollabServer } from './server-role';
import {
  createUser,
  purgeDocument,
  seedDocument,
  seedGrant,
  serverDatabaseUrl,
  tombstone,
  trashDocument,
  type GrantRole,
} from './test/local';

/** Connected as `collab_server`, as the server is. */
const sql = postgres(serverDatabaseUrl, { onnotice: () => {} });
afterAll(async () => {
  await sql.end();
});

/** Through the helper, as the server calls it. */
const check = (
  ...args: Parameters<typeof checkAccess> extends [unknown, ...infer Rest] ? Rest : never
) => asCollabServer(sql, (tx) => checkAccess(tx, ...args));

const current = String(CONTENT_SCHEMA_VERSION);
const content = (id: string) => `doc:${id}`;
const comments = (id: string) => `doc:${id}:comments`;

describe('checkAccess', () => {
  let owner: string;
  const members = {} as Record<GrantRole, string>;
  let stranger: string;
  let docId: string;

  beforeAll(async () => {
    owner = await createUser();
    stranger = await createUser();
    docId = await seedDocument(owner);
    for (const role of ['editor', 'commenter', 'viewer'] as const) {
      members[role] = await createUser();
      await seedGrant(docId, members[role], role);
    }
  });

  const userFor = (role: 'owner' | GrantRole) => (role === 'owner' ? owner : members[role]);

  it.each([
    ['owner', 'content', false],
    ['editor', 'content', false],
    ['commenter', 'content', true],
    ['viewer', 'content', true],
    ['owner', 'comments', false],
    ['editor', 'comments', false],
    ['commenter', 'comments', false],
    ['viewer', 'comments', true],
  ] as const)('%s on %s: readOnly %s', async (role, kind, readOnly) => {
    const name = kind === 'content' ? content(docId) : comments(docId);
    expect(await check(userFor(role), name, current)).toEqual({
      ok: true,
      documentId: docId,
      kind,
      readOnly,
      outdatedSchema: false,
    });
  });

  it('a stranger is forbidden, live or trashed', async () => {
    const doc = await seedDocument(owner);
    expect(await check(stranger, content(doc), current)).toEqual({
      ok: false,
      reason: 'forbidden',
    });
    await trashDocument(doc);
    expect(await check(stranger, content(doc), current)).toEqual({
      ok: false,
      reason: 'forbidden',
    });
  });

  it('a trashed document admits only the owner, read-only for both kinds', async () => {
    const doc = await seedDocument(owner);
    await seedGrant(doc, members.editor, 'editor');
    await trashDocument(doc);
    for (const name of [content(doc), comments(doc)]) {
      expect(await check(owner, name, current)).toMatchObject({
        ok: true,
        readOnly: true,
      });
      expect(await check(members.editor, name, current)).toEqual({
        ok: false,
        reason: 'trashed',
      });
    }
  });

  it('purged and missing documents are not_found', async () => {
    const doc = await seedDocument(owner);
    await purgeDocument(doc);
    expect(await check(owner, content(doc), current)).toEqual({
      ok: false,
      reason: 'not_found',
    });
    expect(await check(owner, comments(randomUUID()), current)).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('a tombstoned profile is forbidden', async () => {
    const doc = await seedDocument(owner);
    const leaver = await createUser();
    await seedGrant(doc, leaver, 'editor');
    await tombstone(leaver);
    expect(await check(leaver, content(doc), current)).toEqual({
      ok: false,
      reason: 'forbidden',
    });
  });

  it('a user with no profile is forbidden', async () => {
    expect(await check(randomUUID(), content(docId), current)).toEqual({
      ok: false,
      reason: 'forbidden',
    });
  });

  it('a bad name runs no query', async () => {
    // Every query on this connection fails, so reaching the database would throw.
    const dead = postgres('postgresql://nobody:x@127.0.0.1:1/none', { connect_timeout: 1 });
    try {
      for (const name of ['doc:nope', `doc:${docId.toUpperCase()}`, `${docId}`, '']) {
        // Called directly, not through the helper: the helper itself would query.
        expect(
          await checkAccess(dead as unknown as postgres.TransactionSql, owner, name, current),
        ).toEqual({
          ok: false,
          reason: 'invalid_name',
        });
      }
    } finally {
      await dead.end();
    }
  });

  it('a lower schema version makes content read-only and outdated', async () => {
    const lower = CONTENT_SCHEMA_VERSION > 1 ? String(CONTENT_SCHEMA_VERSION - 1) : '0';
    expect(await check(owner, content(docId), lower)).toMatchObject({
      ok: true,
      readOnly: true,
      outdatedSchema: true,
    });
  });

  it('a missing version is outdated', async () => {
    expect(await check(members.editor, content(docId), null)).toMatchObject({
      ok: true,
      readOnly: true,
      outdatedSchema: true,
    });
  });

  it.each(['1.5', '0', '-1', ' 1', 'abc', '01', ''])(
    'odd schema versions are outdated: %j',
    async (version) => {
      expect(await check(owner, content(docId), version)).toMatchObject({
        ok: true,
        readOnly: true,
        outdatedSchema: true,
      });
    },
  );

  it('a viewer with an outdated client is told so too', async () => {
    expect(await check(members.viewer, content(docId), null)).toMatchObject({
      ok: true,
      readOnly: true,
      outdatedSchema: true,
    });
  });

  it('a higher version is read-write', async () => {
    expect(
      await check(members.editor, content(docId), String(CONTENT_SCHEMA_VERSION + 1)),
    ).toMatchObject({ ok: true, readOnly: false, outdatedSchema: false });
  });

  it('comments ignore the schema version', async () => {
    for (const version of [null, '0', 'abc']) {
      expect(await check(members.commenter, comments(docId), version)).toEqual({
        ok: true,
        documentId: docId,
        kind: 'comments',
        readOnly: false,
        outdatedSchema: false,
      });
    }
  });
});
