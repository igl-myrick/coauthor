import { useNavigate } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { Menu, type MenuEntry } from '../shell/Menu';
import { useUiStore } from '../ui-store';
import type { DocumentListItem } from './document-list';
import type { ListName } from './document-lists';
import { displayTitle } from './display-title';
import type { RowAction } from './use-row-actions';

/**
 * A list row's "⋯" menu (design system §6, Item row): Open, Share for the owner, the user's
 * own star and archive whatever their role, and Move to trash for the owner. In Trash, which
 * holds only the user's own documents: Restore and Delete forever. A document whose create
 * the server rejected only opens; its badge offers Retry and Discard.
 */
export function DocumentRowMenu({
  list,
  item,
  onAction,
}: {
  list: ListName;
  item: DocumentListItem;
  onAction: (action: RowAction, item: DocumentListItem) => void;
}) {
  const navigate = useNavigate();
  const openShare = useUiStore((state) => state.openShare);
  const act = (label: string, action: RowAction, tone?: 'danger'): MenuEntry => ({
    kind: 'item',
    label,
    tone,
    onSelect: () => {
      onAction(action, item);
    },
  });
  const open: MenuEntry = {
    kind: 'item',
    label: 'Open',
    onSelect: () => {
      void navigate({ to: '/documents/$documentId', params: { documentId: item.id } });
    },
  };
  const entries: MenuEntry[] = [];
  if (item.notSaved === 'create') {
    entries.push(open);
  } else if (list === 'trash') {
    entries.push(act('Restore', 'restore'), act('Delete forever', 'purge', 'danger'));
  } else {
    entries.push(open);
    if (item.isOwner) {
      entries.push({
        kind: 'item',
        label: 'Share',
        onSelect: () => {
          openShare(item.id);
        },
      });
    }
    entries.push(
      item.starred ? act('Unstar', 'unstar') : act('Star', 'star'),
      item.archived ? act('Unarchive', 'unarchive') : act('Archive', 'archive'),
    );
    if (item.isOwner) entries.push(act('Move to trash', 'trash', 'danger'));
  }
  return (
    <Menu
      label={`More actions for "${displayTitle(item.title)}"`}
      buttonTitle={`More actions for "${displayTitle(item.title)}"`}
      button={<Ellipsis size={18} strokeWidth={1.75} aria-hidden />}
      buttonClassName="btn btn-ghost btn-icon btn-sm"
      entries={entries}
      placement="auto"
    />
  );
}
