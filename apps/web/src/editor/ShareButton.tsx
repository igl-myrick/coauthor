import type { Role, Uuid } from '@coauthor/shared';
import { UserPlus, Users } from 'lucide-react';
import { useLayout } from '../shell/layout';
import { useUiStore } from '../ui-store';
import './ShareButton.css';

/**
 * The document header's Share button: Share for the owner, People for everyone else with
 * access (the role from their own grant), who see who has access and can leave there; not on
 * a trashed document, nor on one whose create the server rejected. Opens the share dialog. One button element either way, so a role
 * change while the dialog is open keeps focus's way back to it.
 */
export function ShareButton({
  documentId,
  role,
  trashed,
  createRejected = false,
}: {
  documentId: Uuid;
  role: Role | null;
  trashed: boolean;
  createRejected?: boolean;
}) {
  const openShare = useUiStore((state) => state.openShare);
  const phone = useLayout() === 'phone';
  if (role === null || trashed || createRejected) return null;

  const onClick = () => {
    openShare(documentId);
  };
  const label = role === 'owner' ? 'Share' : 'People';
  const Icon = role === 'owner' ? UserPlus : Users;
  if (phone) {
    return (
      <button type="button" className="btn btn-ghost btn-icon" aria-label={label} onClick={onClick}>
        <Icon size={18} strokeWidth={1.75} aria-hidden />
      </button>
    );
  }
  return (
    <button type="button" className="btn btn-ghost share-button" onClick={onClick}>
      <Icon size={16} strokeWidth={1.75} aria-hidden />
      {label}
    </button>
  );
}
