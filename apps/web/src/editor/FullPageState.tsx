import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { DocumentHeader } from './DocumentHeader';
// `.document-screen` is the document screen's.
import './DocumentScreen.css';
import './FullPageState.css';

/**
 * A state that takes a document's place (design system §6, "Full-page state"): an icon, a
 * heading, a line and a way out, under the document header, so phones keep their menu button.
 * When it replaces an open document, focus went with the document, so the heading takes it and
 * a screen reader hears what happened; focus anywhere else is left alone.
 */
export function FullPageState({
  icon,
  heading,
  line,
  note,
  action,
}: {
  icon: ReactNode;
  heading: string;
  line: ReactNode;
  /** A second line, when there is more to know. */
  note?: string | undefined;
  action: ReactNode;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  // As it shows, not in an effect after it: focus is never on nothing in between.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) headingRef.current?.focus();
  }, []);

  return (
    <div className="document-screen">
      <DocumentHeader>{null}</DocumentHeader>
      <div className="full-page-state">
        {icon}
        <h1 ref={headingRef} tabIndex={-1}>
          {heading}
        </h1>
        <p className="text-secondary">{line}</p>
        {note !== undefined && <p className="text-secondary">{note}</p>}
        {action}
      </div>
    </div>
  );
}
