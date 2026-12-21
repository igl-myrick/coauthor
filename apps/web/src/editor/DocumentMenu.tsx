import { Ellipsis } from 'lucide-react';
import { displayTitle } from '../documents/display-title';
import { Menu, type MenuEntry } from '../shell/Menu';
import type { CopyAvailability } from './copy-availability';

/**
 * The document header's "⋯" menu (design system §4.4): Make a copy, for every role (copies
 * design). Not shown when there is nothing it could do.
 */
export function DocumentMenu({
  title,
  availability,
  onCopy,
}: {
  title: string;
  availability: CopyAvailability;
  onCopy: () => void;
}) {
  if (availability.kind === 'hidden') return null;
  const copy: MenuEntry = {
    kind: 'item',
    label: availability.kind === 'busy' ? 'Making a copy…' : 'Make a copy',
    disabled: availability.kind !== 'ready',
    hint: availability.kind === 'blocked' ? availability.reason : undefined,
    onSelect: onCopy,
  };
  return (
    <Menu
      label={`More actions for "${displayTitle(title)}"`}
      button={<Ellipsis size={18} strokeWidth={1.75} aria-hidden />}
      buttonClassName="btn btn-ghost btn-icon btn-sm"
      entries={[copy]}
      placement="auto"
    />
  );
}
