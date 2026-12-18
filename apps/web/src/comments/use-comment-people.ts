import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { useMemo } from 'react';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import type { AvatarPerson } from '../people/Avatar';
import { personFor } from '../sharing/collaborators';

const NOBODY = new Map<string, AvatarPerson | null>();

/**
 * Comment authors by user ID, from the profiles on this device: by profile, not by grant, so
 * people who no longer have access keep their names. `null` is "Unknown user" (a missing or
 * deleted profile); an ID not in the map is still being read.
 */
export function useCommentPeople(
  db: LocalDatabase,
  ids: readonly string[],
): ReadonlyMap<string, AvatarPerson | null> {
  const key = useMemo(() => [...new Set(ids)].sort().join(','), [ids]);
  const people = useKeyedLiveQuery(key, async () => {
    const wanted = key === '' ? [] : key.split(',');
    // Any client can write any author ID; Dexie only takes what could be a key.
    const profiles = await db.profiles.bulkGet(wanted as Uuid[]);
    return new Map(wanted.map((id, index) => [id, personFor(profiles[index])]));
  }, [db]);
  return people ?? NOBODY;
}
