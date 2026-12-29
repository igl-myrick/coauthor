import { Check, CloudOff, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';

export type StatusTone = 'success' | 'syncing' | 'warning';
export type Status = { text: string; tone: StatusTone };

/** The icon for each tone, in the document's header and the rail. */
export const STATUS_ICONS = { success: Check, syncing: RefreshCw, warning: CloudOff } as const;

/** How long unsynced changes last before a line says "Syncing…" (no flicker while typing). */
const SYNCING_DELAY_MS = 1000;

/**
 * The status shown, which holds the last success for a second when changes become unsynced, so
 * typing doesn't make the line (and screen readers) flicker. Every other change shows at once.
 *
 * `fromEmpty`: "Syncing…" also waits its second when nothing shows yet.
 */
export function useShownStatus(
  status: Status | null,
  { fromEmpty = false }: { fromEmpty?: boolean } = {},
): Status | null {
  const waits = (before: Status | null) =>
    status?.tone === 'syncing' && (before === null ? fromEmpty : before.tone === 'success');
  const [shown, setShown] = useState(() => (waits(null) ? null : status));
  const [pending, setPending] = useState<Status | null>(null);

  // By its words, not the object: an equal status doesn't start the second over.
  // With nothing pending, `null` counts as pending, so the header keeps its words; the rail
  // (`fromEmpty`) clears them.
  const isPending = isSame(status, pending) && !(fromEmpty && pending === null);

  // Adjusted while rendering (React's pattern for state derived from a changing prop).
  if (!isSame(status, shown) && !isPending) {
    if (waits(shown)) {
      setPending(status);
    } else {
      setShown(status);
      setPending(null);
    }
  } else if (isSame(status, shown) && pending !== null) {
    setPending(null);
  }

  useEffect(() => {
    if (pending === null) return;
    const timer = setTimeout(() => {
      setShown(pending);
      setPending(null);
    }, SYNCING_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [pending]);

  return shown;
}

function isSame(a: Status | null, b: Status | null): boolean {
  return a?.text === b?.text && a?.tone === b?.tone;
}
