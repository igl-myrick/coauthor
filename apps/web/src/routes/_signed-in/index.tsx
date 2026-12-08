import { createFileRoute, useRouteContext } from '@tanstack/react-router';
import { useState } from 'react';
import { useAllDocuments } from '../../documents/all-documents';
import { DocumentList } from '../../documents/DocumentList';
import { ListHeading } from '../../list/ListHeading';

export const Route = createFileRoute('/_signed-in/')({
  component: AllDocuments,
});

/** The All documents list (design system §4.3), read live from the local database. */
function AllDocuments() {
  const { db, userId } = useRouteContext({ from: '/_signed-in' });
  const items = useAllDocuments(db, userId);
  const [query, setQuery] = useState('');

  return (
    <>
      <ListHeading
        title="All documents"
        searchLabel="Search documents"
        query={query}
        onQueryChange={setQuery}
      />
      <DocumentList items={items} query={query} />
    </>
  );
}
