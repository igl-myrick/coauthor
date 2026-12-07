// The one place entries enter the outbox: their order, and the combining of spec §6.1.
//
// An entry is unsent while `attempts === 0`. The sync worker increments `attempts` in the
// transaction that picks an entry for a batch, before sending it, so combining never
// changes an entry that may be in flight.

import { Dexie } from 'dexie';
import { uuidv7, type MutationOp, type MutationPayloads, type Timestamp } from '@coauthor/shared';
import type { LocalDatabase } from './database';
import type { OutboxEntity, OutboxEntry } from './records';

/** What a repository function passes to `enqueue`. */
export type NewEntry = {
  [Op in MutationOp]: {
    op: Op;
    entityId: string;
    payload: MutationPayloads[Op];
    baseVersion: number | null;
  };
}[MutationOp];

const entityOf = (op: MutationOp): OutboxEntity =>
  // Every op is `<entity>.<name>`; `OutboxEntry` checks the pairing at the type level.
  op.slice(0, op.indexOf('.')) as OutboxEntity;

/**
 * Appends the entry, or combines it into an unsent one (spec §6.1). Must run inside a
 * read-write transaction that includes `db.outbox`.
 */
export async function enqueue(db: LocalDatabase, entry: NewEntry, now: Timestamp): Promise<void> {
  if (entry.op === 'document.update' && (await mergeUpdate(db, entry))) return;
  if (entry.op === 'userState.touch' && (await replaceTouch(db, entry))) return;

  // The cast joins `entity` to its op, which TypeScript cannot follow through the spread.
  await db.outbox.add({
    ...entry,
    mutationId: uuidv7(),
    entity: entityOf(entry.op),
    createdAt: await nextCreatedAt(db, now),
    attempts: 0,
  } as OutboxEntry);
}

/**
 * `now`, or 1 ms after the newest entry when `now` is not later, so the worker sends
 * entries in the order they were made, even within one millisecond.
 */
async function nextCreatedAt(db: LocalDatabase, now: Timestamp): Promise<Timestamp> {
  const newest = await db.outbox.orderBy('createdAt').last();
  if (newest === undefined) return now;
  const after = Date.parse(newest.createdAt) + 1;
  return Date.parse(now) >= after ? now : new Date(after).toISOString();
}

/**
 * Merges the patch into the document's newest `document` entry, only if that entry is an
 * unsent update; the later fields win. Returns whether it merged.
 */
async function mergeUpdate(
  db: LocalDatabase,
  entry: Extract<NewEntry, { op: 'document.update' }>,
): Promise<boolean> {
  const entries = await db.outbox
    .where('[entity+entityId+op]')
    .between(['document', entry.entityId, Dexie.minKey], ['document', entry.entityId, Dexie.maxKey])
    .toArray();
  const newest = entries.reduce<OutboxEntry | undefined>(
    (max, e) => (max === undefined || e.createdAt > max.createdAt ? e : max),
    undefined,
  );
  if (newest?.op !== 'document.update' || newest.attempts !== 0) return false;

  await db.outbox.update(newest.mutationId, {
    payload: { ...newest.payload, patch: { ...newest.payload.patch, ...entry.payload.patch } },
  });
  return true;
}

/** Replaces the payload of the document's unsent touch, wherever it is. Returns whether it did. */
async function replaceTouch(
  db: LocalDatabase,
  entry: Extract<NewEntry, { op: 'userState.touch' }>,
): Promise<boolean> {
  const unsent = await db.outbox
    .where('[entity+entityId+op]')
    .equals(['userState', entry.entityId, 'userState.touch'])
    .filter((e) => e.attempts === 0)
    .first();
  if (unsent === undefined) return false;

  await db.outbox.update(unsent.mutationId, { payload: entry.payload });
  return true;
}
