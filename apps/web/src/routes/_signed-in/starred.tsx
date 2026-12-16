import { createFileRoute } from '@tanstack/react-router';
import { DocumentListPage } from '../../documents/DocumentListPage';

export const Route = createFileRoute('/_signed-in/starred')({
  component: Starred,
});

/** Starred (lists design). */
function Starred() {
  return <DocumentListPage list="starred" />;
}
