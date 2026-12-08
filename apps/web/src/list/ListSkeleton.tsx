import { useEffect, useState } from 'react';
import './ListStates.css';

/**
 * A list still loading (design system §5): nothing for `delayMs`, so a fast load doesn't
 * flicker, then skeleton rows. Hidden from screen readers; the list says it is busy.
 */
export function ListSkeleton({ rows = 5, delayMs = 300 }: { rows?: number; delayMs?: number }) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setShown(true);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [delayMs]);

  if (!shown) return null;
  return (
    <div className="list-skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="list-skeleton-row">
          <span className="list-skeleton-icon" />
          <span className="list-skeleton-bar" />
        </div>
      ))}
    </div>
  );
}
