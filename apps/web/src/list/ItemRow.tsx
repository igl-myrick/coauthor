import type { ReactNode } from 'react';
import { useLayout } from '../shell/layout';
import './ItemRow.css';

/**
 * One row of a list (design system §6, Item row): the item's icon and link, its owner, its
 * collaborators, a time (when it was last edited, say), a badge slot and a "⋯" menu. It takes
 * what to show, not a document, so V2's project rows reuse it. On phones it is two lines: the
 * title, then "owner · time"; collaborators show on desktop only, the menu everywhere.
 *
 * `marker` is a small sign right after the title (a star); a long title is cut short before it.
 *
 * `link` is the item's link, with the title as its text and `className="item-row-link"`;
 * that class stretches it over the whole row. The menu sits above it.
 */
export function ItemRow({
  icon,
  link,
  marker,
  owner,
  time,
  collaborators,
  menu,
  badge,
}: {
  icon: ReactNode;
  link: ReactNode;
  marker?: ReactNode;
  owner: string;
  /** `label` names the time for screen readers. */
  time: { label: string; text: string };
  collaborators?: ReactNode;
  menu?: ReactNode;
  badge?: ReactNode;
}) {
  const layout = useLayout();
  const phone = layout === 'phone';
  return (
    <li
      className="item-row"
      data-layout={phone ? 'phone' : 'wide'}
      data-collaborators={layout === 'desktop' ? '' : undefined}
    >
      <span className="item-row-icon">{icon}</span>
      <span className="item-row-title">
        {link}
        {marker}
      </span>
      <span className="item-row-meta">
        <span className="item-row-owner">
          <span className="sr-only">Owner: </span>
          {owner}
        </span>
        {phone && <span aria-hidden="true"> · </span>}
        <span className="item-row-time">
          <span className="sr-only">{time.label}: </span>
          {time.text}
        </span>
      </span>
      {layout === 'desktop' && <span className="item-row-collaborators">{collaborators}</span>}
      {!phone && <span className="item-row-menu">{menu}</span>}
      {phone && menu !== undefined && <span className="item-row-menu">{menu}</span>}
      {badge !== undefined && <span className="item-row-badge">{badge}</span>}
    </li>
  );
}
