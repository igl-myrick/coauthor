import { useUiStore } from '../ui-store';
import { OpenShareDialog } from './OpenShareDialog';

/**
 * The share dialog (share dialog design), mounted once in the signed-in layout and open while
 * the UI store names a document. Everything that opens it only sets that ID.
 */
export function ShareDialog() {
  const documentId = useUiStore((state) => state.shareDocumentId);
  if (documentId === null) return null;
  // Keyed, so another document gets a fresh dialog (and fresh stand-in names).
  return <OpenShareDialog key={documentId} documentId={documentId} />;
}
