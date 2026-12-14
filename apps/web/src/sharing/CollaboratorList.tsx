import type { ProfileSearchResult, Uuid } from '@coauthor/shared';
import { useId } from 'react';
import { Avatar, type AvatarPerson } from '../people/Avatar';
import { CollaboratorControls, type ManageRows } from './CollaboratorControls';
import type { CollaboratorEntry } from './collaborators';
import { ROLE_LABELS } from './role-words';

/**
 * The share dialog's "People with access": every unrevoked grant, the owner first. A person
 * just added here shows their search result's name until their profile reaches the device.
 * With `manage` (the owner), every row but the owner's and a rejected one gets a role select
 * and a menu; otherwise roles show as text.
 */
export function CollaboratorList({
  userId,
  entries,
  standIns,
  manage,
}: {
  userId: Uuid;
  entries: CollaboratorEntry[];
  standIns: ReadonlyMap<Uuid, ProfileSearchResult>;
  manage: ManageRows | null;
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
          const { role } = entry;
          const managed = manage !== null && role !== 'owner' && entry.syncState !== 'conflict';
          return (
            <li
              key={entry.principalId}
              className="share-dialog-person"
              data-principal-id={entry.principalId}
            >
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
              {managed ? (
                <CollaboratorControls
                  entry={{ ...entry, role }}
                  name={name}
                  manage={manage}
                  onRevoked={(focusNext) => {
                    focusNext?.focus();
                  }}
                />
              ) : (
                <span className="share-dialog-person-role">{ROLE_LABELS[role]}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
