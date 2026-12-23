import { Ellipsis } from 'lucide-react';
import { displayTitle } from '../documents/display-title';
import { Menu, type MenuEntry } from '../shell/Menu';
import type { CopyAvailability, ExportAvailability } from './document-rules';
import './DocumentMenu.css';

/**
 * The document header's "⋯" menu (design system §4.4): Make a copy (copies design), then Export
 * as HTML and Print or save as PDF (import/export design), for every role. Not shown when there
 * is nothing it could do.
 */
export function DocumentMenu({
  title,
  availability,
  onCopy,
  exportAvailability,
  onExport,
  onPrint,
}: {
  title: string;
  availability: CopyAvailability;
  onCopy: () => void;
  exportAvailability: ExportAvailability;
  onExport: () => void;
  onPrint: () => void;
}) {
  const entries: MenuEntry[] = [];
  if (availability.kind !== 'hidden') {
    entries.push({
      kind: 'item',
      label: availability.kind === 'busy' ? 'Making a copy…' : 'Make a copy',
      disabled: availability.kind !== 'ready',
      hint: availability.kind === 'blocked' ? availability.reason : undefined,
      onSelect: onCopy,
    });
  }
  if (exportAvailability.kind !== 'hidden') {
    const blocked = exportAvailability.kind === 'blocked';
    entries.push({
      kind: 'group',
      label: 'Export',
      entries: [
        {
          kind: 'item',
          label: 'Export as HTML',
          disabled: blocked,
          hint: blocked ? 'Update the app to export' : undefined,
          onSelect: onExport,
        },
        {
          kind: 'item',
          label: 'Print or save as PDF',
          disabled: blocked,
          hint: blocked ? 'Update the app to print' : undefined,
          onSelect: onPrint,
        },
      ],
    });
  }
  if (entries.length === 0) return null;
  return (
    <Menu
      label={`More actions for "${displayTitle(title)}"`}
      buttonTitle={`More actions for "${displayTitle(title)}"`}
      button={<Ellipsis size={18} strokeWidth={1.75} aria-hidden />}
      buttonClassName="btn btn-ghost btn-icon btn-sm document-menu-button"
      entries={entries}
      placement="auto"
    />
  );
}
