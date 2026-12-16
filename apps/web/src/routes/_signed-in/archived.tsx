import { createFileRoute } from '@tanstack/react-router';
import { DocumentListPage } from '../../documents/DocumentListPage';

export const Route = createFileRoute('/_signed-in/archived')({
  component: Archived,
});

/** Archived (lists design). */
function Archived() {
  return <DocumentListPage list="archived" />;
}
