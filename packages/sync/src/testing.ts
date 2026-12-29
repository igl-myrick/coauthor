// Test fixtures for this package's tests. Not exported from `index.ts`.

import {
  uuidv7,
  type AccessGrantRow,
  type DocumentRow,
  type DocumentUserStateRow,
  type ProfileRow,
  type PullPage,
  type PushBatch,
  type PushEntry,
  type PushResult,
  type PushResults,
  type RejectionReason,
  type Uuid,
} from '@coauthor/shared';
import { attachPersistence } from '@coauthor/editor/persistence';
import type { LocalDatabase } from './database';
import type {
  AccessGrantRecord,
  DocumentRecord,
  DocumentUserStateRecord,
  OutboxEntry,
  RefusedEdits,
  RejectedChange,
} from './records';
import type { SyncTransport } from './transport';

const SEEDED_AT = '2026-12-01T09:00:00.000Z';

/** Signs a user in on `db`; returns the user ID. */
export async function signIn(db: LocalDatabase, userId: Uuid = uuidv7()): Promise<Uuid> {
  await db.syncMeta.put({ key: 'userId', value: userId });
  return userId;
}

/** A synced document at `version: 3`. */
export async function seedDocument(
  db: LocalDatabase,
  overrides: Partial<DocumentRecord> = {},
): Promise<DocumentRecord> {
  const row: DocumentRecord = {
    id: uuidv7(),
    title: 'Notes',
    allowCopies: true,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    contentEditedAt: null,
    deletedAt: null,
    deletedBy: null,
    purgedAt: null,
    version: 3,
    changeSeq: 10,
    syncState: 'synced',
    ...overrides,
  };
  await db.documents.put(row);
  return row;
}

/** A synced editor grant at `version: 2`. */
export async function seedGrant(
  db: LocalDatabase,
  overrides: Partial<AccessGrantRecord> & { resourceId: Uuid; principalId: Uuid },
): Promise<AccessGrantRecord> {
  const row: AccessGrantRecord = {
    id: uuidv7(),
    resourceType: 'document',
    principalType: 'user',
    role: 'editor',
    sourceLinkId: null,
    grantedBy: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    revokedAt: null,
    version: 2,
    changeSeq: 11,
    syncState: 'synced',
    ...overrides,
  };
  await db.accessGrants.put(row);
  return row;
}

/** A synced state row: not starred, not archived, never opened, unless overridden. */
export async function seedUserState(
  db: LocalDatabase,
  overrides: Partial<DocumentUserStateRecord> & { userId: Uuid; documentId: Uuid },
): Promise<DocumentUserStateRecord> {
  const row: DocumentUserStateRecord = {
    starred: false,
    starredChangedAt: null,
    archived: false,
    archivedChangedAt: null,
    lastOpenedAt: null,
    changeSeq: 12,
    syncState: 'synced',
    ...overrides,
  };
  await db.documentUserState.put(row);
  return row;
}

/** A rejected rename of the document. Returns its `mutationId`. */
export function seedRejectedChange(
  db: LocalDatabase,
  documentId: Uuid,
  overrides: Partial<Pick<RejectedChange, 'reason' | 'changedAt'>> = {},
): Promise<Uuid> {
  return db.rejectedChanges.put({
    mutationId: uuidv7(),
    documentId,
    op: 'document.update',
    payload: { id: documentId, patch: { title: 'Mine' } },
    reason: 'forbidden',
    changedAt: SEEDED_AT,
    ...overrides,
  });
}

/** Refused edits of the document's content, with a copy set aside. Returns their `id`. */
export function seedRefusedEdits(
  db: LocalDatabase,
  documentId: Uuid,
  overrides: Partial<Omit<RefusedEdits, 'documentId'>> = {},
): Promise<Uuid> {
  return db.refusedEdits.put({
    id: uuidv7(),
    documentId,
    kind: 'content',
    role: 'viewer',
    refusedAt: SEEDED_AT,
    copy: new Uint8Array([1, 2, 3]),
    comments: 0,
    ...overrides,
  });
}

/** Every outbox entry, oldest first. */
export function outboxEntries(db: LocalDatabase): Promise<OutboxEntry[]> {
  return db.outbox.orderBy('createdAt').toArray();
}

const SERVER_AT = '2026-12-01T09:00:00.000Z';

/** A server document row, as a pull sends it. */
export function serverDocument(overrides: Partial<DocumentRow> = {}): DocumentRow {
  return {
    id: uuidv7(),
    title: 'Notes',
    allow_copies: true,
    created_at: SERVER_AT,
    updated_at: SERVER_AT,
    content_edited_at: null,
    deleted_at: null,
    deleted_by: null,
    purged_at: null,
    version: 3,
    change_seq: 20,
    ...overrides,
  };
}

/** A server editor grant row. */
export function serverGrant(
  overrides: Partial<AccessGrantRow> & { resource_id: Uuid; principal_id: Uuid },
): AccessGrantRow {
  return {
    id: uuidv7(),
    resource_type: 'document',
    principal_type: 'user',
    role: 'editor',
    source_link_id: null,
    granted_by: null,
    created_at: SERVER_AT,
    updated_at: SERVER_AT,
    revoked_at: null,
    version: 2,
    change_seq: 21,
    ...overrides,
  };
}

/** A server state row: not starred, not archived, never opened. */
export function serverUserState(
  overrides: Partial<DocumentUserStateRow> & { user_id: Uuid; document_id: Uuid },
): DocumentUserStateRow {
  return {
    starred: false,
    starred_changed_at: null,
    archived: false,
    archived_changed_at: null,
    last_opened_at: null,
    change_seq: 22,
    ...overrides,
  };
}

/** A server profile row. */
export function serverProfile(overrides: Partial<ProfileRow> = {}): ProfileRow {
  return {
    id: uuidv7(),
    display_name: 'Sam',
    avatar_url: null,
    email: 'sam@example.com',
    created_at: SERVER_AT,
    updated_at: SERVER_AT,
    change_seq: 23,
    deleted_at: null,
    ...overrides,
  };
}

/** An empty last page. */
export function page(overrides: Partial<PullPage> = {}): PullPage {
  return {
    documents: [],
    grants: [],
    user_state: [],
    profiles: [],
    removed: [],
    cursor: 100,
    has_more: false,
    ...overrides,
  };
}

/** A transport that records its calls. Push throws unless a handler is given; pull is empty. */
export function fakeTransport(
  handlers: Partial<SyncTransport> = {},
): SyncTransport & { pushed: PushBatch[]; pulled: number[] } {
  const pushed: PushBatch[] = [];
  const pulled: number[] = [];
  return {
    pushed,
    pulled,
    push(batch) {
      pushed.push(batch);
      if (handlers.push === undefined) return Promise.reject(new Error('unexpected push'));
      return handlers.push(batch);
    },
    pull(cursor, limit) {
      pulled.push(cursor);
      if (handlers.pull === undefined) return Promise.resolve(page({ cursor }));
      return handlers.pull(cursor, limit);
    },
  };
}

/** The server's answer that it applied the entry. */
export const appliedResult = (entry: PushEntry, row: PushResult['row']): PushResult => ({
  mutation_id: entry.mutation_id,
  status: 'applied',
  row,
});

/** The server's answer that it rejected the entry. */
export const rejectedResult = (
  entry: PushEntry,
  reason: RejectionReason,
  row: PushResult['row'],
): PushResult => ({
  mutation_id: entry.mutation_id,
  status: 'rejected',
  reason,
  row,
});

/** A transport whose n-th push answers with the n-th handler; pushes beyond them fail. */
export function respond(...handlers: ((batch: PushBatch) => PushResults | Promise<PushResults>)[]) {
  let calls = 0;
  return fakeTransport({
    push: async (batch) => {
      const handler = handlers[calls++];
      if (handler === undefined) throw new Error('offline');
      return handler(batch);
    },
  });
}

/** An in-memory FIFO lock shaped like `navigator.locks.request`; honors `options.signal`. */
export function fakeLocks(): Pick<LockManager, 'request'> {
  let tail: Promise<void> = Promise.resolve();

  const request = (
    name: string,
    optionsOrCallback: LockOptions | LockGrantedCallback<unknown>,
    maybeCallback?: LockGrantedCallback<unknown>,
  ): Promise<unknown> => {
    const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
    const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
    if (callback === undefined) return Promise.reject(new TypeError('A lock callback is required'));
    const { signal } = options;
    const abortError = (): Error => new DOMException('Aborted', 'AbortError');
    if (signal?.aborted) return Promise.reject(abortError());

    // The next request waits until this one's callback has finished (or it was aborted).
    const previous = tail;
    let release: () => void = () => undefined;
    tail = new Promise<void>((resolve) => (release = resolve));

    return new Promise<unknown>((resolve, reject) => {
      let waiting = true;
      signal?.addEventListener('abort', () => {
        if (!waiting) return;
        waiting = false;
        reject(abortError());
      });
      void previous.then(() => {
        if (!waiting) return release();
        waiting = false;
        // `Lock` has only `name` and `mode`.
        Promise.resolve(callback({ name, mode: 'exclusive' }))
          .then(resolve, reject)
          .finally(release);
      });
    });
  };
  return { request } as Pick<LockManager, 'request'>;
}

type YDoc = Parameters<typeof attachPersistence>[1];

/**
 * Types into the content or comments stored under `key`, as an open document would, and returns
 * once it is saved. `yjs` is not a dependency of this package, so the `Y.Doc` comes from the
 * class of the one `y-dexie` puts on a content row.
 */
export async function writeContent(db: LocalDatabase, key: string): Promise<void> {
  const probe = uuidv7();
  await db.contents.add({ key: probe });
  const row = (await db.contents.get(probe)) as unknown as { doc: YDoc };
  const YDocClass = row.doc.constructor as new () => YDoc;
  await db.contents.delete(probe);

  const doc = new YDocClass();
  const handle = attachPersistence(db, doc, key);
  await handle.whenSynced;
  const rows = () => db.table('$contents.doc_updates').where('k').equals(key).count();
  const before = await rows();
  doc.getText('t').insert(0, 'secret');
  while ((await rows()) <= before) await new Promise((resolve) => setTimeout(resolve, 5));
  await handle.detach();
}

/** Records everything stored under `key` as on the server. */
export async function markAllUploaded(db: LocalDatabase, key: string): Promise<void> {
  const rows = await db.table('$contents.doc_updates').where('k').equals(key).primaryKeys();
  await db.contentUploads.put({ key, through: Math.max(...(rows as number[])) });
}
