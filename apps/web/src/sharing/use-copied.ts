import { useCallback, useEffect, useState } from 'react';

const COPIED_FOR_MS = 2000;

/** Whether something was copied in the last two seconds, for a button that then says so. */
export function useCopied(): [copied: boolean, markCopied: () => void] {
  // Each copy is a new object, so copying again restarts the wait.
  const [copied, setCopied] = useState<object | null>(null);

  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => {
      setCopied(null);
    }, COPIED_FOR_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const markCopied = useCallback(() => {
    setCopied({});
  }, []);
  return [copied !== null, markCopied];
}
