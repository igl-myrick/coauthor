import 'fake-indexeddb/auto';
import {
  createDocument,
  createLocalDatabase,
  createSyncWorker,
  leaveDocument,
  purgeDocument,
  renameDocument,
  revokeAccess,
  shareDocument,
  trashDocument,
  type LocalDatabase,
  type SyncTransport,
  type SyncWorker,
} from '@coauthor/sync';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createUser, runId, sql, uniqueEmail } from './harness';
import { applyAs, currentCursor, pullAs } from './mutations';

type Device = { db: LocalDatabase; worker: SyncWorker; sync: () => Promise<void> };

/** A lock manager that grants every request at once: each device has its own database. */
const locks: Pick<LockManager, 'request'> = {
  // The overloads differ only in whether options come before the callback, which is last.
  request: (name: string, ...rest: unknown[]) => {
    const callback = rest.at(-1) as LockGrantedCallback<unknown>;
    return Promise.resolve(callback({ name, mode: 'exclusive' }));
  },
};

let dbCount = 0;
let devices: Device[] = [];

/**
 * A signed-in device for `userId`, whose worker calls the real RPCs as that user. `wrap`
 * may change the transport. The worker holds its lock, and its interval and debounce are
 * an hour, so only `sync()` runs it.
 */
async function deviceFor(
  userId: string,
  wrap: (transport: SyncTransport) => SyncTransport = (t) => t,
): Promise<Device> {
  const db = createLocalDatabase(`sync-worker-${runId}-${dbCount++}`);
  await db.syncMeta.put({ key: 'userId', value: userId });
  const transport = wrap({
    push: (batch) => applyAs(userId, batch),
    pull: (cursor, limit) => pullAs(userId, cursor, limit),
  });
  const worker = createSyncWorker(db, transport, {
    locks,
    events: null,
    intervalMs: 3_600_000,
    debounceMs: 3_600_000,
  });
  // `syncNow()` runs only while the worker holds its lock, which `start()` asks for. The
  // run `start()` begins is awaited here, so each later `sync()` is exactly one run.
  worker.start();
  await worker.syncNow();
  const device: Device = { db, worker, sync: () => worker.syncNow() };
  devices.push(device);
  return device;
}

/** Runs once and fails the test if the run failed. */
async function synced(device: Device): Promise<void> {
  await device.sync();
  expect(device.worker.lastError).toBeNull();
}

afterEach(async () => {
  for (const { db, worker } of devices) {
    await worker.stop();
    await db.delete();
  }
  devices = [];
});

let a: string;
let b: string;

beforeEach(async () => {
  a = await createUser({ email: uniqueEmail('owner'), name: 'Ana' });
  b = await createUser({ email: uniqueEmail('editor'), name: 'Ben' });
});

/** A's document, shared with B as an editor; both devices synced. */
async function sharedDocument(): Promise<{ docId: string; deviceA: Device; deviceB: Device }> {
  const deviceA = await deviceFor(a);
  const deviceB = await deviceFor(b);
  const docId = await createDocument(deviceA.db, { title: '' });
  await renameDocument(deviceA.db, docId, 'Plan');
  await shareDocument(deviceA.db, docId, b, 'editor');
  await synced(deviceA);
  await synced(deviceB);
  return { docId, deviceA, deviceB };
}

async function serverVersion(docId: string): Promise<number> {
  const [row] = await sql<{ version: number }[]>`
    select version from public.documents where id = ${docId}`;
  return row!.version;
}

describe('the sync worker against local Supabase', () => {
  it('create, rename and share reach the collaborator', async () => {
    const { docId, deviceA, deviceB } = await sharedDocument();

    expect(await deviceB.db.documents.get(docId)).toMatchObject({
      title: 'Plan',
      syncState: 'synced',
    });
    const grants = await deviceB.db.accessGrants
      .where('[resourceType+resourceId]')
      .equals(['document', docId])
      .toArray();
    expect(grants.map((g) => [g.principalId, g.role]).sort()).toEqual(
      [
        [a, 'owner'],
        [b, 'editor'],
      ].sort(),
    );
    expect(await deviceB.db.profiles.get(a)).toMatchObject({ id: a, displayName: 'Ana' });

    expect(await deviceA.db.outbox.count()).toBe(0);
    const rowsA = [
      ...(await deviceA.db.documents.toArray()),
      ...(await deviceA.db.accessGrants.toArray()),
    ];
    expect(rowsA).toHaveLength(3);
    expect(rowsA.map((r) => r.syncState)).toEqual(['synced', 'synced', 'synced']);
  });

  it("a forbidden change is recorded, and the row is the server's", async () => {
    const { docId, deviceB } = await sharedDocument();

    await trashDocument(deviceB.db, docId);
    await synced(deviceB);

    expect(await deviceB.db.documents.get(docId)).toMatchObject({
      deletedAt: null,
      syncState: 'synced',
    });
    expect(await deviceB.db.rejectedChanges.toArray()).toMatchObject([
      { op: 'document.trash', documentId: docId, reason: 'forbidden' },
    ]);
    expect(await deviceB.db.outbox.count()).toBe(0);
  });

  it("revoking clears the collaborator's device", async () => {
    const { docId, deviceA, deviceB } = await sharedDocument();
    await deviceB.db.contents.bulkAdd([{ key: docId }, { key: `${docId}:comments` }]);

    await revokeAccess(deviceA.db, docId, b);
    await synced(deviceA);
    await synced(deviceB);

    expect(await deviceB.db.documents.get(docId)).toBeUndefined();
    expect(await deviceB.db.contents.count()).toBe(0);
  });

  it('a purge wins over an unsent rename', async () => {
    const { docId, deviceA, deviceB } = await sharedDocument();

    await trashDocument(deviceA.db, docId);
    await purgeDocument(deviceA.db, docId);
    await synced(deviceA);
    await renameDocument(deviceB.db, docId, 'Too late');
    await synced(deviceB);

    expect(await deviceB.db.documents.get(docId)).toBeUndefined();
    expect(await deviceB.db.accessGrants.count()).toBe(0);
    expect(await deviceB.db.outbox.count()).toBe(0);
  });

  it('a lost response is re-sent and resolves once', async () => {
    const deviceA = await deviceFor(a);
    let dropNextResponse = false;
    const deviceB = await deviceFor(b, (transport) => ({
      ...transport,
      push: async (batch) => {
        const results = await transport.push(batch);
        if (!dropNextResponse) return results;
        dropNextResponse = false;
        throw new Error('response lost');
      },
    }));
    const docId = await createDocument(deviceA.db, { title: 'Plan' });
    await shareDocument(deviceA.db, docId, b, 'editor');
    await synced(deviceA);
    await synced(deviceB);
    const before = await serverVersion(docId);

    await renameDocument(deviceB.db, docId, 'Final plan');
    dropNextResponse = true;
    await deviceB.sync();
    expect(deviceB.worker.lastError?.message).toBe('response lost');
    expect(await deviceB.db.outbox.count()).toBe(1);
    expect(await serverVersion(docId)).toBe(before + 1);

    await synced(deviceB);
    expect(await deviceB.db.outbox.count()).toBe(0);
    expect(await deviceB.db.documents.get(docId)).toMatchObject({
      title: 'Final plan',
      syncState: 'synced',
    });
    expect(await serverVersion(docId)).toBe(before + 1);
  });

  it('a rejected leave brings the document back and is recorded', async () => {
    const { docId, deviceA } = await sharedDocument();

    await leaveDocument(deviceA.db, docId);
    expect(await deviceA.db.documents.get(docId)).toBeUndefined();
    await synced(deviceA);

    expect(await deviceA.db.documents.get(docId)).toMatchObject({
      title: 'Plan',
      syncState: 'synced',
    });
    expect(await deviceA.db.rejectedChanges.toArray()).toMatchObject([
      { op: 'grant.leave', documentId: docId, reason: 'owner_rule' },
    ]);
    expect(await deviceA.db.outbox.count()).toBe(0);
  });

  it('a share of a document trashed elsewhere is recorded', async () => {
    const { docId, deviceA } = await sharedDocument();
    const laptop = await deviceFor(a);
    const third = await createUser({ email: uniqueEmail('third'), name: 'Cleo' });
    await trashDocument(deviceA.db, docId);
    await synced(deviceA);

    await shareDocument(laptop.db, docId, third, 'viewer');
    await synced(laptop);

    expect(await laptop.db.rejectedChanges.toArray()).toMatchObject([
      { op: 'grant.set', documentId: docId, payload: { principalId: third }, reason: 'trashed' },
    ]);
    expect(await laptop.db.accessGrants.get(['document', docId, 'user', third])).toBeUndefined();
    expect((await laptop.db.documents.get(docId))?.deletedAt).not.toBeNull();
  });

  it('reset drops a document whose tombstone is gone', async () => {
    const { docId, deviceA, deviceB } = await sharedDocument();
    await revokeAccess(deviceA.db, docId, b);
    await synced(deviceA);

    const [before] = await sql<{ seq: string }[]>`select seq::text from public.sync_horizon`;
    try {
      await sql`
        delete from public.access_grants
        where resource_type = 'document' and resource_id = ${docId} and principal_id = ${b}`;
      const cursorB = await deviceB.db.syncMeta.get('cursor');
      const horizon = await currentCursor();
      expect(horizon).toBeGreaterThan(Number(cursorB?.value));
      await sql`update public.sync_horizon set seq = ${horizon}`;

      await synced(deviceB);

      expect(await deviceB.db.documents.get(docId)).toBeUndefined();
      expect(await deviceB.db.accessGrants.count()).toBe(0);
    } finally {
      await sql`update public.sync_horizon set seq = ${before!.seq}`;
    }
  });
});
