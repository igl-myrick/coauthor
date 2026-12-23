import type { Uuid } from '@coauthor/shared';
import { UserPlus, Users } from 'lucide-react';
import { useLayout } from '../shell/layout';
import { useUiStore } from '../ui-store';
import type { ShareAccess } from './document-rules';
import './ShareButton.css';

/**
 * The document header's Share button: Share for the owner, People for everyone else with
 * access, who see who has access and can leave there. Opens the share dialog. One button element
 * either way, so a role change while the dialog is open keeps focus's way back to it.
 */
export function ShareButton({
  documentId,
  access,
}: {
  documentId: Uuid;
  access: NonNullable<ShareAccess>;
}) {
  const openShare = useUiStore((state) => state.openShare);
  const phone = useLayout() === 'phone';

  const onClick = () => {
    openShare(documentId);
  };
  const label = access === 'share' ? 'Share' : 'People';
  const Icon = access === 'share' ? UserPlus : Users;
  if (phone) {
    return (
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        aria-label={label}
        title={label}
        onClick={onClick}
      >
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
