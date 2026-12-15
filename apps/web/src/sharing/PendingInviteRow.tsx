import type { Invite } from '@coauthor/shared';
import { Ellipsis } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Avatar } from '../people/Avatar';
import { Menu } from '../shell/Menu';
import { inviteMessage } from './invite-message';
import { inviteFailure, isExpired } from './invites';
import { ROLE_LABELS } from './role-words';
import type { Invites } from './use-invites';

const COPIED_FOR_MS = 2000;

/** `Expires Jan 14`, with the year when it isn't this one, or `Expired`. */
function expiryText(invite: Invite, now: Date): string {
  if (isExpired(invite, now)) return 'Expired';
  const at = new Date(invite.expiresAt);
  const day = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(at);
  return `Expires ${day}`;
}

/**
 * One pending invite (invites design, "Pending invites"): copy the message for the person, or
 * invite them again once it has expired, and a "⋯" menu to revoke it. Revoking doesn't ask
 * first: nobody loses access or work.
 */
export function PendingInviteRow({
  invite,
  invites,
  title,
  announce,
  onGone,
}: {
  invite: Invite;
  invites: Invites;
  /** The document's title, for the message. */
  title: string;
  announce: (text: string) => void;
  /** Called when the invite is about to leave the list; the list moves focus once it has. */
  onGone: () => void;
}) {
  const { email, role } = invite;
  const emailId = useId();
  const [failure, setFailure] = useState<string | null>(null);
  // Each copy is a new object, so copying again restarts the wait.
  const [copied, setCopied] = useState<object | null>(null);
  const [uncopied, setUncopied] = useState<string | null>(null);
  const busy = useRef(false);
  const expired = isExpired(invite, new Date());

  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => {
      setCopied(null);
    }, COPIED_FOR_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  /** Runs one action at a time; a failure shows in the row. */
  const run = async (action: () => Promise<void>, failed: (error: unknown) => string) => {
    if (busy.current) return;
    busy.current = true;
    setFailure(null);
    try {
      await action();
    } catch (error) {
      console.warn('An invite action failed', error);
      setFailure(failed(error));
    } finally {
      busy.current = false;
    }
  };

  const copy = async () => {
    const message = inviteMessage({
      title,
      email,
      expiresAt: invite.expiresAt,
      origin: window.location.origin,
    });
    setUncopied(null);
    try {
      // Missing outside a secure context, whatever its type says: that throws here too.
      await navigator.clipboard.writeText(message);
      setCopied({});
      announce(`Copied the message for ${email}`);
    } catch (error) {
      console.warn('Copying the invite message failed', error);
      setUncopied(message);
    }
  };

  const inviteAgain = () =>
    run(
      async () => {
        const outcome = await invites.invite(email, role);
        announce(`${outcome === 'added' ? 'Added' : 'Invited'} ${email} as ${role}`);
        if (outcome === 'added') onGone();
      },
      (error) => inviteFailure(error, email),
    );

  const revoke = () =>
    run(
      async () => {
        await invites.revoke(invite);
        announce(`Revoked the invite for ${email}`);
        onGone();
      },
      () => `Couldn't revoke the invite for ${email}. Try again.`,
    );

  return (
    <li>
      <div className="share-dialog-person">
        <Avatar person={null} size="medium" />
        <span className="share-dialog-person-text">
          <span id={emailId} className="share-dialog-person-name" title={email}>
            {email}
          </span>
          <span className="share-dialog-person-state">
            {`${ROLE_LABELS[role]} · ${expiryText(invite, new Date())}`}
          </span>
        </span>
        <span className="share-dialog-person-controls">
          <button
            type="button"
            className="btn btn-sm share-dialog-invite-action"
            aria-describedby={emailId}
            disabled={expired && !invites.canChange}
            onClick={() => {
              void (expired ? inviteAgain() : copy());
            }}
          >
            {expired ? 'Invite again' : copied !== null ? 'Copied' : 'Copy message'}
          </button>
          <Menu
            label={`More actions for ${email}`}
            button={<Ellipsis size={18} strokeWidth={1.75} aria-hidden />}
            buttonClassName="btn btn-ghost btn-icon btn-sm share-dialog-invite-more"
            entries={[
              {
                kind: 'item',
                label: 'Revoke invite',
                tone: 'danger',
                disabled: !invites.canChange,
                onSelect: () => {
                  void revoke();
                },
              },
            ]}
          />
        </span>
      </div>
      {failure !== null && (
        <p role="alert" className="share-dialog-note" data-tone="danger">
          {failure}
        </p>
      )}
      {uncopied !== null && (
        <div className="share-dialog-invite-message">
          <p role="alert" className="share-dialog-note">
            Couldn&apos;t copy. Copy it from here.
          </p>
          <textarea
            readOnly
            rows={6}
            aria-label={`Message for ${email}`}
            value={uncopied}
            ref={selectAll}
          />
        </div>
      )}
    </li>
  );
}

/** Focuses and selects the message once, when its field appears. */
function selectAll(field: HTMLTextAreaElement | null) {
  field?.focus();
  field?.select();
}
