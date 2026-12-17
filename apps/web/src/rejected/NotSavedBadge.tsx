import { TriangleAlert } from 'lucide-react';
import { displayTitle } from '../documents/display-title';
import './NotSavedBadge.css';

/** A list row's "Not saved" (rejected changes design, "Where it shows"): opens the dialog. */
export function NotSavedBadge({ title, onOpen }: { title: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm not-saved-badge"
      aria-label={`Not saved: "${displayTitle(title)}"`}
      onClick={onOpen}
    >
      <TriangleAlert size={14} strokeWidth={1.75} aria-hidden />
      Not saved
    </button>
  );
}
