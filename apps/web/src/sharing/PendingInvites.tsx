import type { Uuid } from '@coauthor/shared';
import { useEffect, useId, useRef } from 'react';
import { PendingInviteRow } from './PendingInviteRow';
import type { Invites } from './use-invites';

/**
 * The share dialog's "Pending invites", for the owner (invites design). Nothing while there
 * are none. coauthor sends no email, so it says the owner has to pass the message on.
 */
export function PendingInvites({
  invites,
  title,
  announce,
  searchField,
}: {
  invites: Invites;
  title: string;
  announce: (text: string) => void;
  searchField: () => HTMLElement | null;
}) {
  const headingId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const { status, pending } = invites;
  const latest = useRef(pending);
  // An invite on its way out, and its place in the list, until it has left.
  const leaving = useRef<{ id: Uuid; position: number } | null>(null);

  // Whether Try again was pressed, until the list it asked for shows.
  const retried = useRef(false);

  // Focus goes to the row that took its place, else the one before it, else the search field;
  // only if it went with the row, so it is never taken from where the user has moved it.
  const focusAfterLeaving = () => {
    const gone = leaving.current;
    if (gone === null || latest.current.some((invite) => invite.id === gone.id)) return;
    leaving.current = null;
    focusRow(gone.position);
  };

  const focusRow = (position: number) => {
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const actions = [
      ...(listRef.current?.querySelectorAll<HTMLElement>('.share-dialog-invite-action') ?? []),
    ];
    const next = actions[position] ?? actions[position - 1] ?? searchField();
    next?.focus();
  };

  useEffect(() => {
    latest.current = pending;
    focusAfterLeaving();
    if (retried.current && status === 'ready') {
      retried.current = false;
      focusRow(0);
    }
  });

  if (status === 'none' || (status === 'ready' && pending.length === 0)) return null;
  return (
    <section className="share-dialog-people" aria-labelledby={headingId}>
      <h3 id={headingId}>Pending invites</h3>
      {status === 'error' ? (
        <>
          <p className="share-dialog-note">Couldn&apos;t load pending invites.</p>
          <button
            type="button"
            className="btn btn-sm share-dialog-invite-retry"
            onClick={() => {
              retried.current = true;
              invites.retry();
            }}
          >
            Try again
          </button>
        </>
      ) : (
        <>
          <p className="share-dialog-note">
            coauthor doesn&apos;t send emails. Copy the message and send it yourself.
          </p>
          <ul ref={listRef} aria-labelledby={headingId}>
            {pending.map((invite, position) => (
              <PendingInviteRow
                key={invite.id}
                invite={invite}
                invites={invites}
                title={title}
                announce={announce}
                onGone={() => {
                  leaving.current = { id: invite.id, position };
                  focusAfterLeaving();
                }}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
