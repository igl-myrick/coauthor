import type { ProfileSearchResult, Role, Uuid } from '@coauthor/shared';
import { useId } from 'react';
import { Avatar, type AvatarPerson } from '../people/Avatar';
import type { CollaboratorEntry } from './collaborators';

const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  editor: 'Editor',
  commenter: 'Commenter',
  viewer: 'Viewer',
};

/**
 * The share dialog's "People with access": every unrevoked grant, the owner first, roles as
 * text. A person just added here shows their search result's name until their profile
 * reaches the device.
 */
export function CollaboratorList({
  userId,
  entries,
  standIns,
}: {
  userId: Uuid;
  entries: CollaboratorEntry[];
  standIns: ReadonlyMap<Uuid, ProfileSearchResult>;
}) {
  const headingId = useId();
  return (
    <section className="share-dialog-people" aria-labelledby={headingId}>
      <h3 id={headingId}>People with access</h3>
      <ul aria-labelledby={headingId}>
        {entries.map((entry) => {
          const standIn = standIns.get(entry.principalId);
          const person: AvatarPerson | null = entry.person ?? standIn ?? null;
          const email = entry.person !== null ? entry.email : (standIn?.email ?? null);
          const name =
            entry.principalId === userId ? 'You' : (person?.displayName ?? 'Unknown user');
          return (
            <li key={entry.principalId} className="share-dialog-person">
              <Avatar person={person} size="medium" />
              <span className="share-dialog-person-text">
                <span className="share-dialog-person-name">{name}</span>
                {email !== null && <span className="share-dialog-person-email">{email}</span>}
                {entry.syncState === 'pending' && (
                  <span className="share-dialog-person-state">Waiting to sync</span>
                )}
                {entry.syncState === 'conflict' && (
                  <span className="share-dialog-person-state" data-tone="danger">
                    Not saved
                  </span>
                )}
              </span>
              <span className="share-dialog-person-role">{ROLE_LABELS[entry.role]}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
