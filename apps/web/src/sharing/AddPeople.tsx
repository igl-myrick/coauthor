import type { ProfileSearchResult, Role, Uuid } from '@coauthor/shared';
import { shareDocument, type LocalDatabase } from '@coauthor/sync';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Avatar } from '../people/Avatar';
import type { CollaboratorEntry } from './collaborators';
import { useProfileSearch } from './profile-search';

export type SharedRole = Exclude<Role, 'owner'>;

const ROLES: { value: SharedRole; label: string }[] = [
  { value: 'editor', label: 'Editor' },
  { value: 'commenter', label: 'Commenter' },
  { value: 'viewer', label: 'Viewer' },
];

const SEARCHING_AFTER_MS = 300;

/** `flag`, but only once it has been true for `ms` milliseconds. */
function useDelayedFlag(flag: boolean, ms: number): boolean {
  // One token per stretch of `flag` being true, so a new stretch waits again.
  const token = useMemo(() => (flag ? {} : null), [flag]);
  const [elapsedFor, setElapsedFor] = useState<object | null>(null);
  useEffect(() => {
    if (token === null) return;
    const timer = setTimeout(() => {
      setElapsedFor(token);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [token, ms]);
  return token !== null && elapsedFor === token;
}

/**
 * The share dialog's search: find a person and add them with a role (`grant.set` through
 * `shareDocument`, so it is in the outbox). People who already have access can't be added
 * again: that would change their role, which is not this dialog's job yet.
 */
export function AddPeople({
  db,
  documentId,
  userId,
  collaborators,
  onAdded,
}: {
  db: LocalDatabase;
  documentId: Uuid;
  userId: Uuid;
  collaborators: CollaboratorEntry[];
  onAdded: (person: ProfileSearchResult, role: SharedRole) => void;
}) {
  const [text, setText] = useState('');
  const [role, setRole] = useState<SharedRole>('editor');
  const [adding, setAdding] = useState<Uuid | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const fieldRef = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const search = useProfileSearch(userId, text);
  const searching = useDelayedFlag(search.status === 'loading', SEARCHING_AFTER_MS);
  const fieldId = useId();
  const roleId = useId();
  const disabled = search.availability !== 'available';
  const stateOf = new Map(collaborators.map((entry) => [entry.principalId, entry.syncState]));

  const add = async (person: ProfileSearchResult) => {
    if (busy.current) return;
    busy.current = true;
    setAdding(person.id);
    try {
      await shareDocument(db, documentId, person.id, role);
      onAdded(person, role);
      setAnnouncement(`Added ${person.displayName} as ${role}`);
      setText('');
      fieldRef.current?.focus();
    } finally {
      busy.current = false;
      setAdding(null);
    }
  };

  let note: string | null = null;
  if (search.availability === 'offline') note = 'Connect to the internet to add people.';
  else if (search.availability === 'no_session') note = 'Sign in again to add people.';
  else if (search.status === 'error') note = "Couldn't search. Try again.";
  else if (search.status === 'success' && search.results.length === 0) {
    note =
      "No one found. People you haven't shared with yet are found by their full email address.";
  } else if (searching) note = 'Searching…';

  return (
    <section className="share-dialog-add" aria-label="Add people">
      <div className="share-dialog-search">
        <div className="share-dialog-field">
          <label htmlFor={fieldId}>Add people</label>
          <input
            ref={fieldRef}
            id={fieldId}
            type="search"
            placeholder="Name or email"
            autoComplete="off"
            value={text}
            disabled={disabled}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </div>
        <div className="share-dialog-role">
          <label htmlFor={roleId}>Role</label>
          <select
            id={roleId}
            value={role}
            disabled={disabled}
            onChange={(event) => {
              setRole(event.target.value as SharedRole);
            }}
          >
            {ROLES.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {note !== null && <p className="share-dialog-note">{note}</p>}
      {!disabled && search.status === 'success' && search.results.length > 0 && (
        <ul className="share-dialog-results" aria-label="Search results">
          {search.results.map((person) => {
            const state = stateOf.get(person.id);
            return (
              <li key={person.id} className="share-dialog-person">
                <Avatar person={person} size="medium" />
                <span className="share-dialog-person-text">
                  <span className="share-dialog-person-name">{person.displayName}</span>
                  <span className="share-dialog-person-email">{person.email}</span>
                </span>
                {state === undefined ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Add ${person.displayName}`}
                    disabled={adding !== null}
                    onClick={() => {
                      void add(person);
                    }}
                  >
                    Add
                  </button>
                ) : state === 'conflict' ? (
                  <span className="share-dialog-person-state" data-tone="danger">
                    Not saved
                  </span>
                ) : (
                  <span className="share-dialog-person-state">Has access</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="sr-only" role="status">
        {announcement}
      </p>
    </section>
  );
}
