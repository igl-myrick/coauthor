import { useLayoutEffect, useRef } from 'react';
import './AppUpdatedScreen.css';

/**
 * Takes the whole app's place once a newer version has upgraded the local database, which this
 * one can no longer use (old tabs design). It never reloads by itself. The heading takes focus,
 * since whatever had it is gone, so a screen reader hears what happened.
 */
export function AppUpdatedScreen({ onReload }: { onReload: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <main className="app-updated">
      <h1 ref={headingRef} tabIndex={-1}>
        coauthor has been updated
      </h1>
      <p className="text-secondary">
        Reload this tab to keep working. Your saved changes are kept.
      </p>
      <button type="button" className="btn btn-primary" onClick={onReload}>
        Reload
      </button>
    </main>
  );
}
