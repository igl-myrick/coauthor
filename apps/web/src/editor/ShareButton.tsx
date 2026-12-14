import type { Role, Uuid } from '@coauthor/shared';
import { UserPlus } from 'lucide-react';
import { useLayout } from '../shell/layout';
import { useUiStore } from '../ui-store';
import './ShareButton.css';

/**
 * The document header's Share button: for everyone with access (the role from their own
 * grant), since non-owners see who has access and leave there; not on a trashed document.
 * Opens the share dialog.
 */
export function ShareButton({
  documentId,
  role,
  trashed,
}: {
  documentId: Uuid;
  role: Role | null;
  trashed: boolean;
}) {
  const openShare = useUiStore((state) => state.openShare);
  const phone = useLayout() === 'phone';
  if (role === null || trashed) return null;

  const onClick = () => {
    openShare(documentId);
  };
  if (phone) {
    return (
      <button type="button" className="btn btn-ghost btn-icon" aria-label="Share" onClick={onClick}>
        <UserPlus size={18} strokeWidth={1.75} aria-hidden />
      </button>
    );
  }
  return (
    <button type="button" className="btn btn-ghost share-button" onClick={onClick}>
      <UserPlus size={16} strokeWidth={1.75} aria-hidden />
      Share
    </button>
  );
}
