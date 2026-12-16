import { createFileRoute } from '@tanstack/react-router';
import { DocumentListPage } from '../../documents/DocumentListPage';

export const Route = createFileRoute('/_signed-in/shared')({
  component: SharedWithYou,
});

/** Shared with you. Not `/share`, which opens a share link (lists design). */
function SharedWithYou() {
  return <DocumentListPage list="shared" />;
}
