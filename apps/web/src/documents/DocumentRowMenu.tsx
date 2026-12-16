import { useNavigate } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { Menu, type MenuEntry } from '../shell/Menu';
import { useUiStore } from '../ui-store';
import type { DocumentListItem } from './document-list';
import { displayTitle } from './display-title';
import type { RowAction } from './use-row-actions';

/**
 * A list row's "⋯" menu (design system §6, Item row): Open, Share for the owner, and the
 * user's own star and archive, whatever their role.
 */
export function DocumentRowMenu({
  item,
  onAction,
}: {
  item: DocumentListItem;
  onAction: (action: RowAction, item: DocumentListItem) => void;
}) {
  const navigate = useNavigate();
  const openShare = useUiStore((state) => state.openShare);
  const entries: MenuEntry[] = [
    {
      kind: 'item',
      label: 'Open',
      onSelect: () => {
        void navigate({ to: '/documents/$documentId', params: { documentId: item.id } });
      },
    },
  ];
  if (item.isOwner) {
    entries.push({
      kind: 'item',
      label: 'Share',
      onSelect: () => {
        openShare(item.id);
      },
    });
  }
  const personal = (label: string, action: RowAction): MenuEntry => ({
    kind: 'item',
    label,
    onSelect: () => {
      onAction(action, item);
    },
  });
  entries.push(
    item.starred ? personal('Unstar', 'unstar') : personal('Star', 'star'),
    item.archived ? personal('Unarchive', 'unarchive') : personal('Archive', 'archive'),
  );
  return (
    <Menu
      label={`More actions for "${displayTitle(item.title)}"`}
      button={<Ellipsis size={18} strokeWidth={1.75} aria-hidden />}
      buttonClassName="btn btn-ghost btn-icon btn-sm"
      entries={entries}
      placement="auto"
    />
  );
}
