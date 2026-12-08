import { Link } from '@tanstack/react-router';
import { FileText } from 'lucide-react';
import type { ReactNode } from 'react';
import { ItemRow } from '../list/ItemRow';
import { formatLastEdited } from '../list/last-edited';
import { ListEmpty } from '../list/ListEmpty';
import { ListSkeleton } from '../list/ListSkeleton';
import { useLayout } from '../shell/layout';
import type { DocumentListItem } from './all-documents';
import { displayTitle } from './display-title';
import './DocumentList.css';

/**
 * The All documents list: skeleton rows while loading, the empty state, a "no matches" state
 * for a search, or the rows. `items` is `undefined` while loading.
 */
export function DocumentList({
  items,
  query,
  emptyAction,
}: {
  items: DocumentListItem[] | undefined;
  query: string;
  emptyAction?: ReactNode;
}) {
  const wide = useLayout() !== 'phone';
  const needle = query.trim().toLocaleLowerCase();
  const shown = items?.filter((item) => item.title.toLocaleLowerCase().includes(needle));

  let body: ReactNode;
  if (items === undefined || shown === undefined) {
    body = <ListSkeleton />;
  } else if (items.length === 0) {
    body = (
      <ListEmpty
        heading="Start your first document"
        line="Documents you create, and those shared with you, appear here."
        action={emptyAction}
      />
    );
  } else if (shown.length === 0) {
    body = <ListEmpty heading={`No documents match "${query.trim()}"`} />;
  } else {
    const now = new Date();
    body = (
      <>
        {wide && (
          <div className="document-list-columns" aria-hidden="true">
            <span />
            <span>Name</span>
            <span>Owner</span>
            <span>Last edited</span>
          </div>
        )}
        <ul className="document-list-rows" aria-label="All documents">
          {shown.map((item) => (
            <ItemRow
              key={item.id}
              icon={<FileText size={18} strokeWidth={1.75} aria-hidden />}
              link={
                <Link
                  to="/documents/$documentId"
                  params={{ documentId: item.id }}
                  className="item-row-link"
                >
                  {displayTitle(item.title)}
                </Link>
              }
              owner={item.ownerName}
              lastEdited={formatLastEdited(item.lastEdited, now)}
            />
          ))}
        </ul>
      </>
    );
  }

  return (
    <div className="document-list" aria-busy={items === undefined}>
      {body}
    </div>
  );
}
