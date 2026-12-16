// A document's rejected changes, read live from Dexie (rejected changes design).

import type { Uuid } from '@coauthor/shared';
import {
  isRejectedCreate,
  type DocumentRecord,
  type LocalDatabase,
  type ProfileRecord,
  type RejectedChange,
} from '@coauthor/sync';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import { personFor } from '../sharing/collaborators';
import { wordsFor, type RejectedWords } from './rejected-words';

/** What a document has to say: its create was rejected, some changes were, or nothing. */
export type NotSaved = 'create' | 'changes' | null;

/** `NotSaved` from a row and whether it has rejected changes. A rejected create comes first. */
export function notSavedOf(document: DocumentRecord, hasRejectedChanges: boolean): NotSaved {
  if (isRejectedCreate(document)) return 'create';
  return hasRejectedChanges ? 'changes' : null;
}

/** An open document's `NotSaved`, kept live. While the first read runs, only its row counts. */
export function useNotSaved(db: LocalDatabase, document: DocumentRecord): NotSaved {
  const count = useKeyedLiveQuery(
    document.id,
    () => db.rejectedChanges.where('documentId').equals(document.id).count(),
    [db],
  );
  return notSavedOf(document, (count ?? 0) > 0);
}

export type RejectedChanges = {
  /** Every change, oldest first. */
  mutationIds: Uuid[];
  /** What they say, oldest first. Changes that read the same show once. */
  words: RejectedWords[];
};

/** A document's rejected changes, kept live. `undefined` while the first read runs. */
export function useRejectedChanges(
  db: LocalDatabase,
  documentId: Uuid,
): RejectedChanges | undefined {
  return useKeyedLiveQuery(documentId, () => readRejectedChanges(db, documentId), [db]);
}

async function readRejectedChanges(db: LocalDatabase, documentId: Uuid): Promise<RejectedChanges> {
  const changes = await db.rejectedChanges.where('documentId').equals(documentId).toArray();
  changes.sort((a, b) => Date.parse(a.changedAt) - Date.parse(b.changedAt));
  const people = changes.map(personIn).filter((id) => id !== null);
  const profiles = new Map(
    (await db.profiles.bulkGet(people)).map((profile, i) => [people[i], profile]),
  );

  const words = new Map<string, RejectedWords>();
  for (const change of changes) {
    const person = personIn(change);
    const name = person === null ? '' : nameFor(change, profiles.get(person));
    for (const line of wordsFor(change, name)) words.set(`${line.what}\n${line.why}`, line);
  }
  return { mutationIds: changes.map((change) => change.mutationId), words: [...words.values()] };
}

/** The other person a change is about, or null. */
function personIn(change: RejectedChange): Uuid | null {
  switch (change.op) {
    case 'grant.set':
    case 'grant.revoke':
      return change.payload.principalId;
    case 'grant.transferOwnership':
      return change.payload.toPrincipalId;
    default:
      return null;
  }
}

/**
 * The server sends profiles only for people the user shares something with, so someone whose
 * first share was rejected has none here.
 */
function nameFor(change: RejectedChange, profile: ProfileRecord | undefined): string {
  if (profile === undefined && change.op === 'grant.set') return 'someone you added';
  return personFor(profile)?.displayName ?? 'Unknown user';
}
