import { createDocument, NotSignedInError } from '@coauthor/sync';
import { useNavigate, useRouteContext, useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';

const FAILED = "Couldn't create a document. Try again.";

/**
 * Creates an untitled document through `packages/sync` and opens it. The write goes to
 * Dexie at once; the sync worker sends it later. A second press while one is in progress
 * does nothing, so a double press creates one document.
 */
export function useCreateDocument(): {
  create: () => Promise<void>;
  pending: boolean;
  message: string | null;
} {
  const { db } = useRouteContext({ from: '/_signed-in' });
  const navigate = useNavigate();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // State updates land after the press; the ref stops a second press in the same tick.
  const inProgress = useRef(false);

  const create = async () => {
    if (inProgress.current) return;
    inProgress.current = true;
    setPending(true);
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
      inProgress.current = false;
      setPending(false);
    }
  };

  return { create, pending, message };
}
