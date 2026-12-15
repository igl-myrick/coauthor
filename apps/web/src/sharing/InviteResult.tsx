import { ChevronDown } from 'lucide-react';
import { Avatar } from '../people/Avatar';
import { Menu } from '../shell/Menu';
import type { SharedRole } from './AddPeople';
import { SHARED_ROLE_OPTIONS } from './role-words';

/**
 * The search result for a complete email address no account has: the owner can invite it with
 * a role (invites design, "Inviting"), unless it already has a pending invite.
 */
export function InviteResult({
  email,
  invited,
  disabled,
  onInvite,
}: {
  email: string;
  /** Whether the address has a pending invite that hasn't expired. */
  invited: boolean;
  /** While someone else is being added or invited. */
  disabled: boolean;
  onInvite: (role: SharedRole) => void;
}) {
  return (
    <li className="share-dialog-person">
      <Avatar person={null} size="medium" />
      <span className="share-dialog-person-text">
        <span className="share-dialog-person-name" title={email}>
          {email}
        </span>
        <span className="share-dialog-person-state">No account yet</span>
      </span>
      {invited ? (
        <span className="share-dialog-person-state">Invited</span>
      ) : (
        <Menu
          label={`Invite ${email} as`}
          buttonLabel={`Invite ${email}`}
          button={
            <>
              Invite
              <ChevronDown size={16} strokeWidth={1.75} aria-hidden />
            </>
          }
          buttonClassName="btn btn-sm share-dialog-add"
          buttonDisabled={disabled}
          entries={SHARED_ROLE_OPTIONS.map(({ value }) => ({
            kind: 'item' as const,
            label: `Invite as ${value}`,
            onSelect: () => {
              onInvite(value);
            },
          }))}
        />
      )}
    </li>
  );
}
