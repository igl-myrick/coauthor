import { createFileRoute } from '@tanstack/react-router';
import { DocumentListPage } from '../../documents/DocumentListPage';

export const Route = createFileRoute('/_signed-in/recent')({
  component: Recent,
});

/** Recent (lists design). */
function Recent() {
  return <DocumentListPage list="recent" />;
}
