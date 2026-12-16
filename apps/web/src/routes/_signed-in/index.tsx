import { createFileRoute, useRouteContext } from '@tanstack/react-router';
import { useState } from 'react';
import { useDocumentList } from '../../documents/document-list';
import { DocumentList } from '../../documents/DocumentList';
import { NewDocumentButton } from '../../documents/NewDocumentButton';
import { ListHeading } from '../../list/ListHeading';
import { useLayout } from '../../shell/layout';

export const Route = createFileRoute('/_signed-in/')({
  component: AllDocuments,
});

/** The All documents list (design system §4.3), read live from the local database. */
function AllDocuments() {
  const { db, userId } = useRouteContext({ from: '/_signed-in' });
  const result = useDocumentList(db, userId, 'all');
  const [query, setQuery] = useState('');
  // On phones New document is the list header's "+"; elsewhere it is in the rail.
  const phone = useLayout() === 'phone';

  return (
    <>
      <ListHeading
        title="All documents"
        searchLabel="Search documents"
        query={query}
        onQueryChange={setQuery}
        action={phone ? <NewDocumentButton iconOnly appearance="ghost" /> : undefined}
      />
      <DocumentList list="all" result={result} query={query} emptyAction={<NewDocumentButton />} />
    </>
  );
}
