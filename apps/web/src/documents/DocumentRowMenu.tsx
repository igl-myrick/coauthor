import { useNavigate } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { Menu, type MenuEntry } from '../shell/Menu';
import { useUiStore } from '../ui-store';
import type { DocumentListItem } from './document-list';
import { displayTitle } from './display-title';

/** A list row's "⋯" menu: Open, and Share for the owner (design system §6, Item row). */
export function DocumentRowMenu({ item }: { item: DocumentListItem }) {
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
