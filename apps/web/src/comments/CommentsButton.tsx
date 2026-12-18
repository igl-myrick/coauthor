import { MessageSquare } from 'lucide-react';
import type { Ref } from 'react';

/**
 * The header's Comments button (comments design, "Where threads show"): opens the side panel, or
 * the sheet on phones, at every size, with the number of open threads beside its icon.
 */
export function CommentsButton({
  count,
  open,
  onToggle,
  ref,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const label = `Comments, ${count} open`;
  return (
    <button
      ref={ref}
      type="button"
      className="btn btn-ghost comments-button"
      aria-label={label}
      title={label}
      aria-expanded={open}
      onClick={onToggle}
    >
      <MessageSquare size={18} strokeWidth={1.75} aria-hidden />
      {count > 0 && <span aria-hidden="true">{count}</span>}
    </button>
  );
}
