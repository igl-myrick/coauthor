// Who is behind a presence state's server-stamped user ID, from the document's collaborators on
// this device (presence design, "Names and colors"). Never from awareness: names come only
// from Dexie, which holds exactly the profiles this user may see.

import type { CursorPerson } from '@coauthor/editor';
import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { useMemo } from 'react';
import type { AvatarPerson } from '../people/Avatar';
import { avatarColor } from '../people/avatar-color';
import { useDocumentCollaborators } from '../sharing/collaborators';

const UNKNOWN: CursorPerson = { name: 'Unknown user', color: 'gray' };
const NO_PEOPLE = new Map<Uuid, AvatarPerson | null>();

export type PresencePeople = {
  /** A caret's name and color; changes identity when the people do. */
  describe: (userId: string) => CursorPerson;
  /** The document's collaborators by user ID; `null` for one without a profile here. */
  people: ReadonlyMap<Uuid, AvatarPerson | null>;
};

export function usePresencePeople(db: LocalDatabase, documentId: Uuid): PresencePeople {
  const collaborators = useDocumentCollaborators(db, documentId);
  return useMemo(() => {
    const people =
      collaborators === undefined
        ? NO_PEOPLE
        : new Map(collaborators.map((entry) => [entry.principalId, entry.person]));
    return {
      people,
      describe: (userId) => {
        const person = people.get(userId);
        return person == null ? UNKNOWN : { name: person.displayName, color: avatarColor(userId) };
      },
    };
  }, [collaborators]);
}
