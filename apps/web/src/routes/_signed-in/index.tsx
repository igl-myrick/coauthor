import { createFileRoute } from '@tanstack/react-router';
import { DocumentListPage } from '../../documents/DocumentListPage';

export const Route = createFileRoute('/_signed-in/')({
  component: AllDocuments,
});

/** All documents (lists design). */
function AllDocuments() {
  return <DocumentListPage list="all" />;
}
