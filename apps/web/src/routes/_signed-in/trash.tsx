import { createFileRoute } from '@tanstack/react-router';
import { DocumentListPage } from '../../documents/DocumentListPage';

export const Route = createFileRoute('/_signed-in/trash')({
  component: Trash,
});

/** Trash (Trash design). */
function Trash() {
  return <DocumentListPage list="trash" />;
}
