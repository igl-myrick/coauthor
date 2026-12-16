import { useRouteContext } from '@tanstack/react-router';
import { useState } from 'react';
import { ListHeading } from '../list/ListHeading';
import { useLayout } from '../shell/layout';
import { useDocumentList } from './document-list';
import { DOCUMENT_LISTS, type ListName } from './document-lists';
import { DocumentList } from './DocumentList';
import { NewDocumentButton } from './NewDocumentButton';

/**
 * A document list's page (design system §4.3): its heading with a search of this list, and the
 * list, read live from the local database. Each list's route renders it with the list's name.
 */
export function DocumentListPage({ list }: { list: ListName }) {
  const { db, userId } = useRouteContext({ from: '/_signed-in' });
  const result = useDocumentList(db, userId, list);
  const [query, setQuery] = useState('');
  // On phones New document is the list header's "+"; elsewhere it is in the rail.
  const phone = useLayout() === 'phone';

  return (
    <>
      <ListHeading
        title={DOCUMENT_LISTS[list].title}
        searchLabel="Search documents"
        query={query}
        onQueryChange={setQuery}
        action={phone ? <NewDocumentButton iconOnly appearance="ghost" /> : undefined}
      />
      <DocumentList
        list={list}
        result={result}
        query={query}
        emptyAction={list === 'all' ? <NewDocumentButton /> : undefined}
      />
    </>
  );
}
