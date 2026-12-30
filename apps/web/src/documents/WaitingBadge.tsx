import { CloudOff } from 'lucide-react';
import './WaitingBadge.css';

/**
 * A list row's "Waiting" (sync status design §4): the server isn't known to have the user's
 * changes. It isn't a button, so a click on it opens the document.
 */
export function WaitingBadge() {
  return (
    <span className="waiting-badge">
      <CloudOff size={14} strokeWidth={1.75} aria-hidden />
      Waiting<span className="sr-only"> to sync</span>
    </span>
  );
}
