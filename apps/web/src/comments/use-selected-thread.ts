import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useCallback } from 'react';

const ROUTE = '/_signed-in/documents/$documentId';
const PATH = '/documents/$documentId';

/**
 * The selected thread, kept in the URL as `?comment=` (comments design, "A thread"). Selecting
 * replaces the history entry, so Back leaves the document rather than stepping through threads,
 * and keeps the page where it is: the router otherwise scrolls to the top on every navigation.
 *
 * `selected` follows the URL a moment later, longer on a busy device. So `select` itself skips a
 * thread that is already selected, by the URL: callers that compared with `selected` would drop a
 * click made in between.
 */
export function useSelectedThread(): {
  selected: string | null;
  select: (threadId: string | null) => void;
} {
  const { comment } = useSearch({ from: ROUTE });
  const navigate = useNavigate({ from: PATH });
  const router = useRouter();
  const select = useCallback(
    (threadId: string | null) => {
      const search: { comment?: unknown } = router.latestLocation.search;
      if ((search.comment ?? null) === threadId) return;
      void navigate({
        search: (previous) => {
          const { comment: _dropped, ...rest } = previous;
          void _dropped;
          return threadId === null ? rest : { ...rest, comment: threadId };
        },
        replace: true,
        resetScroll: false,
      });
    },
    [navigate, router],
  );
  return { selected: comment ?? null, select };
}
