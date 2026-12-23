import type { Uuid } from '@coauthor/shared';
import { revokeAccess, shareDocument, type LocalDatabase } from '@coauthor/sync';
import { ChevronDown, Ellipsis } from 'lucide-react';
import { Menu } from '../shell/Menu';
import type { SharedRole } from './AddPeople';
import type { CollaboratorEntry } from './collaborators';
import { ROLE_LABELS, roleWithArticle, SHARED_ROLE_OPTIONS } from './role-words';

/** What the owner's rows need to change roles, revoke and start a transfer. */
export type ManageRows = {
  db: LocalDatabase;
  documentId: Uuid;
  announce: (text: string) => void;
  onTransfer: (principalId: Uuid, name: string) => void;
  /** Asks before revoking; `revoke` runs only if the owner confirms. */
  onRevoke: (name: string, revoke: () => void) => void;
  searchField: () => HTMLElement | null;
};

/**
 * One collaborator's controls for the owner (managing collaborators design): a role menu
 * that writes at once (role picker menus design), and a "⋯" menu with Make owner and Revoke
 * access, each asked first. The role button shows the stored role, so a write that fails
 * shows it again.
 */
export function CollaboratorControls({
  entry,
  name,
  manage,
  onRevoked,
}: {
  entry: CollaboratorEntry & { role: SharedRole };
  name: string;
  manage: ManageRows;
  /** Called once the grant is revoked; the list moves focus once the row has gone. */
  onRevoked: () => void;
}) {
  const { db, documentId, announce } = manage;

  const changeRole = async (role: SharedRole) => {
    try {
      await shareDocument(db, documentId, entry.principalId, role);
      announce(`${name} is now ${roleWithArticle(role)}`);
    } catch (error) {
      console.warn('Changing a role failed', error);
      announce(`Couldn't change ${name}'s role. Try again.`);
    }
  };

  const revoke = async () => {
    try {
      await revokeAccess(db, documentId, entry.principalId);
      announce(`Revoked access for ${name}`);
      onRevoked();
    } catch (error) {
      console.warn('Revoking access failed', error);
      announce(`Couldn't revoke access for ${name}. Try again.`);
    }
  };

  return (
    <span className="share-dialog-person-controls">
      <Menu
        label={`Role for ${name}`}
        button={
          <>
            {ROLE_LABELS[entry.role]}
            <ChevronDown size={16} strokeWidth={1.75} aria-hidden />
          </>
        }
        buttonClassName="btn btn-ghost btn-sm share-dialog-role"
        entries={SHARED_ROLE_OPTIONS.map(({ value, label }) => ({
          kind: 'radio' as const,
          label,
          checked: value === entry.role,
          onSelect: () => {
            if (value !== entry.role) void changeRole(value);
          },
        }))}
      />
      <Menu
        label={`More actions for ${name}`}
        buttonTitle={`More actions for ${name}`}
        button={<Ellipsis size={18} strokeWidth={1.75} aria-hidden />}
        buttonClassName="btn btn-ghost btn-icon btn-sm share-dialog-person-more"
        entries={[
          {
            kind: 'item',
            label: 'Make owner',
            onSelect: () => {
              manage.onTransfer(entry.principalId, name);
            },
          },
          {
            kind: 'item',
            label: 'Revoke access',
            tone: 'danger',
            onSelect: () => {
              manage.onRevoke(name, () => {
                void revoke();
              });
            },
          },
        ]}
      />
    </span>
  );
}
