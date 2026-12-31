import type { Role, Uuid } from '@coauthor/shared';
import type { DocumentRecord } from '@coauthor/sync';
import { useState } from 'react';

/** `role`: the last one known; `null` if none ever was. */
export type LastSeen = { title: string; role: Role | null };

/**
 * The document as this tab last had it, or `null` if it hasn't since `documentId` or `userId`
 * last changed. `document` and `role` are what `useDocumentRow` and `useOwnRole` give. Once the
 * document is gone from this device, nothing else says that it was ever here (lost-access page
 * design).
 */
export function useLastSeen(
  documentId: Uuid,
  userId: Uuid,
  document: DocumentRecord | null | undefined,
  role: Role | null | undefined,
): LastSeen | null {
  const [kept, setKept] = useState<{ documentId: Uuid; userId: Uuid; seen: LastSeen | null }>({
    documentId,
    userId,
    seen: null,
  });
  const same = kept.documentId === documentId && kept.userId === userId;
  const before = same ? kept.seen : null;
  const isHere = document !== null && document !== undefined && document.purgedAt === null;
  // The document and the grant are read apart, so the role can go first: a known one stays.
  const seen = isHere ? { title: document.title, role: role ?? before?.role ?? null } : before;

  // During render, not in an effect: what shows never goes by an earlier render's answer.
  if (!same || seen?.title !== before?.title || seen?.role !== before?.role) {
    setKept({ documentId, userId, seen });
  }
  return seen;
}
