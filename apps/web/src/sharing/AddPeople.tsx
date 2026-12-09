import type { ProfileSearchResult, Role, Uuid } from '@coauthor/shared';
import { NotSignedInError, shareDocument, type LocalDatabase } from '@coauthor/sync';
import { useRouter } from '@tanstack/react-router';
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
const ANNOUNCE_DELAY_MS = 100;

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
  const [failure, setFailure] = useState<string | null>(null);
  // A new object per add, so the same words are announced again.
  const [announcement, setAnnouncement] = useState<{ text: string } | null>(null);
  const [spoken, setSpoken] = useState('');
  const router = useRouter();
  const sectionRef = useRef<HTMLElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const search = useProfileSearch(userId, text);
  const searching = useDelayedFlag(search.status === 'loading' || search.stale, SEARCHING_AFTER_MS);
  const fieldId = useId();
  const roleId = useId();
  const disabled = search.availability !== 'available';
  const stateOf = new Map(collaborators.map((entry) => [entry.principalId, entry.syncState]));

  // Disabling the field under the user's focus would drop focus to the page: keep it in the
  // dialog instead.
  useEffect(() => {
    if (!disabled) return;
    const active = document.activeElement;
    const section = sectionRef.current;
    if (active === null || active === document.body || section?.contains(active) === true) {
      section?.closest('dialog')?.focus();
    }
  }, [disabled]);

  // The live region is emptied when an add starts and filled a moment later, so a screen
  // reader reads a repeated message again.
  useEffect(() => {
    if (announcement === null) return;
    const timer = setTimeout(() => {
      setSpoken(announcement.text);
    }, ANNOUNCE_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [announcement]);

  const add = async (person: ProfileSearchResult) => {
    if (busy.current) return;
    busy.current = true;
    setAdding(person.id);
    setFailure(null);
    try {
      await shareDocument(db, documentId, person.id, role);
      onAdded(person, role);
      setSpoken('');
      setAnnouncement({ text: `Added ${person.displayName} as ${role}` });
      setText('');
      fieldRef.current?.focus();
    } catch (error) {
      console.warn('Adding a collaborator failed', error);
      setFailure(`Couldn't add ${person.displayName}. Try again.`);
      // Signed out in another tab: the signed-in guard sends this tab to sign-in.
      if (error instanceof NotSignedInError) await router.invalidate();
    } finally {
      busy.current = false;
      setAdding(null);
    }
  };

  let note: string | null = null;
  if (search.availability === 'offline') note = 'Connect to the internet to add people.';
  else if (search.availability === 'no_session') note = 'Sign in again to add people.';
  else if (search.status === 'error') note = "Couldn't search. Try again.";
  else if (search.status === 'success' && !search.stale && search.results.length === 0) {
    note =
      "No one found. People you haven't shared with yet are found by their full email address.";
  } else if (searching) note = 'Searching…';

  return (
    <section ref={sectionRef} className="share-dialog-add" aria-label="Add people">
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
              setFailure(null);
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
      {failure !== null && (
        <p role="alert" className="share-dialog-note" data-tone="danger">
          {failure}
        </p>
      )}
      {note !== null && <p className="share-dialog-note">{note}</p>}
      {!disabled && search.status === 'success' && search.results.length > 0 && (
        <ul
          className="share-dialog-results"
          aria-label="Search results"
          aria-busy={search.stale}
          data-stale={search.stale ? '' : undefined}
        >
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
                    disabled={adding !== null || search.stale}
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
        {spoken}
      </p>
    </section>
  );
}
