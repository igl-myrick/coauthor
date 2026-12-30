import type { Uuid } from '@coauthor/shared';
import { Link } from '@tanstack/react-router';
import { FileText, Star } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { ItemRow } from '../list/ItemRow';
import { AvatarStack } from '../people/AvatarStack';
import { formatLastEdited } from '../list/last-edited';
import { ListEmpty } from '../list/ListEmpty';
import { ListSkeleton } from '../list/ListSkeleton';
import { NotSavedBadge } from '../rejected/NotSavedBadge';
import { useLayout } from '../shell/layout';
import { displayTitle } from './display-title';
import { matchDocuments, type DocumentListItem, type DocumentListResult } from './document-list';
import { DOCUMENT_LISTS, type ListName } from './document-lists';
import { DocumentRowMenu } from './DocumentRowMenu';
import type { RowAction } from './use-row-actions';
import { WaitingBadge } from './WaitingBadge';
import './DocumentList.css';

/** The item's time each label names. */
const TIMES = {
  'Last edited': (item: DocumentListItem) => item.lastEdited,
  'Last opened': (item: DocumentListItem) => item.lastOpened,
  Trashed: (item: DocumentListItem) => item.trashedAt,
} as const;

/**
 * One document list: skeleton rows while loading, its empty state, a "no matches" state for a
 * search, or the rows. `result` is `undefined` while loading.
 */
export function DocumentList({
  list,
  result,
  query,
  emptyAction,
  onAction,
  onNotSaved,
  waiting,
  listRef,
}: {
  list: ListName;
  result: DocumentListResult | undefined;
  query: string;
  emptyAction?: ReactNode;
  /** Something a row's menu offers was chosen. */
  onAction: (action: RowAction, item: DocumentListItem) => void;
  /** A row's "Not saved" badge was pressed. */
  onNotSaved: (item: DocumentListItem) => void;
  /** The documents whose rows say they are waiting to sync. */
  waiting: ReadonlySet<Uuid>;
  /** The list of rows, while there are any. */
  listRef?: Ref<HTMLUListElement>;
}) {
  const layout = useLayout();
  const wide = layout !== 'phone';
  const { title, timeLabel, note, empty } = DOCUMENT_LISTS[list];

  let body: ReactNode;
  if (result === undefined) {
    body = <ListSkeleton />;
  } else if (list === 'all' && result.items.length === 0 && result.hasArchived) {
    // Not "Start your first document": there are documents, all put away.
    body = (
      <ListEmpty
        heading="All your documents are archived"
        line={
          <>
            Find them in <Link to="/archived">Archived</Link>.
          </>
        }
        action={emptyAction}
      />
    );
  } else if (result.items.length === 0) {
    body = <ListEmpty heading={empty.heading} line={empty.line} action={emptyAction} />;
  } else {
    const shown = matchDocuments(result.items, query);
    const now = new Date();
    body =
      shown.length === 0 ? (
        <ListEmpty heading={`No documents match "${query.trim()}"`} />
      ) : (
        <>
          {wide && (
            <div
              className="document-list-columns"
              data-collaborators={layout === 'desktop' ? '' : undefined}
              aria-hidden="true"
            >
              <span />
              <span>Name</span>
              <span>Owner</span>
              {layout === 'desktop' && <span>Collaborators</span>}
              <span>{timeLabel}</span>
              <span />
            </div>
          )}
          <ul ref={listRef} className="document-list-rows" aria-label={title}>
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
                marker={
                  item.starred && (
                    <span className="document-list-star">
                      <Star size={14} fill="currentColor" aria-hidden />
                      <span className="sr-only">Starred</span>
                    </span>
                  )
                }
                owner={item.ownerName}
                time={{
                  label: timeLabel,
                  text: formatLastEdited(TIMES[timeLabel](item), now),
                }}
                collaborators={<AvatarStack people={item.collaborators} />}
                menu={<DocumentRowMenu list={list} item={item} onAction={onAction} />}
                badge={
                  // "Not saved" takes the slot when both apply: it asks for something.
                  item.notSaved !== null ? (
                    <NotSavedBadge
                      title={item.title}
                      onOpen={() => {
                        onNotSaved(item);
                      }}
                    />
                  ) : waiting.has(item.id) ? (
                    <WaitingBadge />
                  ) : undefined
                }
              />
            ))}
          </ul>
        </>
      );
  }

  return (
    <div className="document-list" aria-busy={result === undefined}>
      {note !== undefined && result !== undefined && result.items.length > 0 && (
        <p className="document-list-note text-secondary">{note}</p>
      )}
      {body}
    </div>
  );
}
