import type { ReactNode } from 'react';
import { useLayout } from '../shell/layout';
import './ItemRow.css';

/**
 * One row of a list (design system §6, Item row): the item's icon and link, its owner, its
 * collaborators, when it was last edited, a badge slot and a "⋯" menu. It takes what to show,
 * not a document, so V2's project rows reuse it. On phones it is two lines: the title, then
 * "owner · last edited"; collaborators show on desktop only, the menu everywhere.
 *
 * `link` is the item's link, with the title as its text and `className="item-row-link"`;
 * that class stretches it over the whole row. The menu sits above it.
 */
export function ItemRow({
  icon,
  link,
  owner,
  lastEdited,
  collaborators,
  menu,
  badge,
}: {
  icon: ReactNode;
  link: ReactNode;
  owner: string;
  lastEdited: string;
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
      <span className="item-row-title">{link}</span>
      <span className="item-row-meta">
        <span className="item-row-owner">
          <span className="sr-only">Owner: </span>
          {owner}
        </span>
        {phone && <span aria-hidden="true"> · </span>}
        <span className="item-row-edited">
          <span className="sr-only">Last edited: </span>
          {lastEdited}
        </span>
      </span>
      {layout === 'desktop' && <span className="item-row-collaborators">{collaborators}</span>}
      {!phone && <span className="item-row-menu">{menu}</span>}
      {phone && menu !== undefined && <span className="item-row-menu">{menu}</span>}
      {badge !== undefined && <span className="item-row-badge">{badge}</span>}
    </li>
  );
}
