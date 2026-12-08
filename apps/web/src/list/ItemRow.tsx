import type { ReactNode } from 'react';
import { useLayout } from '../shell/layout';
import './ItemRow.css';

/**
 * One row of a list (design system §6, Item row): the item's icon and link, its owner, when
 * it was last edited, and a badge slot. It takes what to show, not a document, so V2's
 * project rows reuse it. On phones it is two lines: the title, then "owner · last edited".
 *
 * `link` is the item's link, with the title as its text and `className="item-row-link"`;
 * that class stretches it over the whole row.
 */
export function ItemRow({
  icon,
  link,
  owner,
  lastEdited,
  badge,
}: {
  icon: ReactNode;
  link: ReactNode;
  owner: string;
  lastEdited: string;
  badge?: ReactNode;
}) {
  const phone = useLayout() === 'phone';
  return (
    <li className="item-row" data-layout={phone ? 'phone' : 'wide'}>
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
      {badge !== undefined && <span className="item-row-badge">{badge}</span>}
    </li>
  );
}
