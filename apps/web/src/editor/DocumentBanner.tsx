import { Eye, Lock, Trash2, TriangleAlert } from 'lucide-react';
import './DocumentBanner.css';

export type BannerKind = 'outdated' | 'no-access' | 'trashed' | 'viewer' | 'commenter';

const BANNERS = {
  outdated: { text: 'Update coauthor to keep editing', Icon: TriangleAlert },
  'no-access': { text: "You don't have access to this document", Icon: Lock },
  trashed: { text: 'This document is in Trash', Icon: Trash2 },
  viewer: { text: 'You can view this document', Icon: Eye },
  commenter: { text: 'You can view and comment on this document', Icon: Eye },
} as const;

/**
 * A banner for something that changes what the user can do here (design system §5). The
 * outdated banner carries the Update action when `onUpdate` is given.
 */
export function DocumentBanner({ kind, onUpdate }: { kind: BannerKind; onUpdate?: () => void }) {
  const { text, Icon } = BANNERS[kind];
  return (
    <div role="status" className="alert document-banner" data-kind={kind}>
      <Icon size={18} strokeWidth={1.75} aria-hidden />
      <span>{text}</span>
      {kind === 'outdated' && onUpdate !== undefined && (
        <button type="button" className="btn btn-sm" onClick={onUpdate}>
          Update
        </button>
      )}
    </div>
  );
}
