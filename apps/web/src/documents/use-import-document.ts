import { NotSignedInError } from '@coauthor/sync';
import { useNavigate, useRouteContext, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useUiStore } from '../ui-store';
import { ImportError, importDocument } from './import-document';

/**
 * Imports an HTML file as a new document and opens it, like New document: one at a time across
 * every Import button. What the import left out goes to the new document's banner.
 */
export function useImportDocument(): {
  importFile: (file: File) => Promise<void>;
  pending: boolean;
  message: string | null;
} {
  const { db } = useRouteContext({ from: '/_signed-in' });
  const navigate = useNavigate();
  const router = useRouter();
  const pending = useUiStore((state) => state.importingDocument);
  const start = useUiStore((state) => state.startImportingDocument);
  const finish = useUiStore((state) => state.finishImportingDocument);
  const setImportNotice = useUiStore((state) => state.setImportNotice);
  const [message, setMessage] = useState<string | null>(null);

  const importFile = async (file: File) => {
    if (!start()) return;
    setMessage(null);
    try {
      const { documentId, dropped } = await importDocument(db, file);
      if (dropped.length > 0) setImportNotice(documentId, dropped);
      await navigate({ to: '/documents/$documentId', params: { documentId } });
    } catch (error) {
      if (error instanceof ImportError) {
        setMessage(error.message);
      } else {
        console.warn('Importing a document failed', error);
        setMessage("Couldn't import on this device.");
      }
      // Signed out in another tab: the signed-in guard sends this tab to sign-in.
      if (error instanceof NotSignedInError) await router.invalidate();
    } finally {
      finish();
    }
  };

  return { importFile, pending, message };
}
