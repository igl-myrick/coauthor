import { Eye, TriangleAlert } from 'lucide-react';
import './DocumentBanner.css';

export type BannerKind = 'outdated' | 'viewer' | 'commenter';

const BANNERS = {
  outdated: { text: 'Update coauthor to keep editing', Icon: TriangleAlert },
  viewer: { text: 'You can view this document', Icon: Eye },
  commenter: { text: 'You can view and comment on this document', Icon: Eye },
} as const;

/** A banner for something that changes what the user can do here (design system §5). */
export function DocumentBanner({ kind }: { kind: BannerKind }) {
  const { text, Icon } = BANNERS[kind];
  return (
    <div role="status" className="alert document-banner" data-kind={kind}>
      <Icon size={18} strokeWidth={1.75} aria-hidden />
      <span>{text}</span>
    </div>
  );
}
