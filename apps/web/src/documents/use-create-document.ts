import { createDocument, NotSignedInError } from '@coauthor/sync';
import { useNavigate, useRouteContext, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useUiStore } from '../ui-store';

const FAILED = "Couldn't create a document. Try again.";

/**
 * Creates an untitled document through `packages/sync` and opens it. The write goes to
 * Dexie at once; the sync worker sends it later. A press on any New document button while
 * one is in progress does nothing (the guard is in the UI store, shared by every button),
 * so a double press, or a press on two buttons, creates one document.
 */
export function useCreateDocument(): {
  create: () => Promise<void>;
  pending: boolean;
  message: string | null;
} {
  const { db } = useRouteContext({ from: '/_signed-in' });
  const navigate = useNavigate();
  const router = useRouter();
  const pending = useUiStore((state) => state.creatingDocument);
  const start = useUiStore((state) => state.startCreatingDocument);
  const finish = useUiStore((state) => state.finishCreatingDocument);
  const [message, setMessage] = useState<string | null>(null);

  const create = async () => {
    if (!start()) return;
    setMessage(null);
    try {
      const documentId = await createDocument(db, { title: '' });
      await navigate({ to: '/documents/$documentId', params: { documentId } });
    } catch (error) {
      console.warn('Creating a document failed', error);
      setMessage(FAILED);
      // Signed out in another tab: the signed-in guard sends this tab to sign-in.
      if (error instanceof NotSignedInError) await router.invalidate();
    } finally {
      finish();
    }
  };

  return { create, pending, message };
}
