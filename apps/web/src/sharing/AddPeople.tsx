import type { ProfileSearchResult, Role, Uuid } from '@coauthor/shared';
import { NotSignedInError, shareDocument, type LocalDatabase } from '@coauthor/sync';
import { useRouter } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Avatar } from '../people/Avatar';
import { Menu } from '../shell/Menu';
import type { CollaboratorEntry } from './collaborators';
import { useProfileSearch } from './profile-search';
import { SHARED_ROLE_OPTIONS } from './role-words';

export type SharedRole = Exclude<Role, 'owner'>;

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
 * again: their role changes in the collaborators list. An add is announced through the
 * dialog's one live region (`announce`).
 */
export function AddPeople({
  db,
  documentId,
  userId,
  collaborators,
  onAdded,
  announce,
}: {
  db: LocalDatabase;
  documentId: Uuid;
  userId: Uuid;
  collaborators: CollaboratorEntry[];
  onAdded: (person: ProfileSearchResult, role: SharedRole) => void;
  announce: (text: string) => void;
}) {
  const [text, setText] = useState('');
  const [adding, setAdding] = useState<Uuid | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const router = useRouter();
  const sectionRef = useRef<HTMLElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const search = useProfileSearch(userId, text);
  const searching = useDelayedFlag(search.status === 'loading' || search.stale, SEARCHING_AFTER_MS);
  const fieldId = useId();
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

  const add = async (person: ProfileSearchResult, role: SharedRole) => {
    if (busy.current) return;
    busy.current = true;
    setAdding(person.id);
    setFailure(null);
    try {
      await shareDocument(db, documentId, person.id, role);
      onAdded(person, role);
      announce(`Added ${person.displayName} as ${role}`);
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
    <section ref={sectionRef} aria-label="Add people">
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
                  <Menu
                    label={`Add ${person.displayName} as`}
                    buttonLabel={`Add ${person.displayName}`}
                    button={
                      <>
                        Add
                        <ChevronDown size={16} strokeWidth={1.75} aria-hidden />
                      </>
                    }
                    buttonClassName="btn btn-sm share-dialog-add"
                    // The person being added keeps an enabled button, where the menu returns
                    // focus; a second choice is ignored while the add runs.
                    buttonDisabled={search.stale || (adding !== null && adding !== person.id)}
                    entries={SHARED_ROLE_OPTIONS.map(({ value }) => ({
                      kind: 'item' as const,
                      label: `Add as ${value}`,
                      onSelect: () => {
                        void add(person, value);
                      },
                    }))}
                  />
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
    </section>
  );
}
