import type { ReactNode } from 'react';
import './ListStates.css';

/** A list with nothing to show (design system §5): a short heading, one line, an action. */
export function ListEmpty({
  heading,
  line,
  action,
}: {
  heading: string;
  line?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="list-empty">
      <h2>{heading}</h2>
      {line !== undefined && <p className="text-secondary">{line}</p>}
      {action}
    </div>
  );
}
