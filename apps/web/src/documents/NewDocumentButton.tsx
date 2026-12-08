import { Plus } from 'lucide-react';
import { useCreateDocument } from './use-create-document';
import './NewDocumentButton.css';

/**
 * New document (design system §4.2, §4.5): the rail's primary button, icon-only when the
 * rail is collapsed; the phone's "+" in the list header (`appearance="ghost"`); and the
 * empty state's action. A failed create says so beside it.
 */
export function NewDocumentButton({
  iconOnly = false,
  appearance = 'primary',
}: {
  iconOnly?: boolean;
  appearance?: 'primary' | 'ghost';
}) {
  const { create, pending, message } = useCreateDocument();
  const className =
    appearance === 'ghost' ? 'btn btn-ghost btn-icon new-document' : 'btn btn-primary new-document';

  return (
    <div className="new-document-wrap" data-icon-only={iconOnly}>
      <button
        type="button"
        className={className}
        aria-disabled={pending}
        onClick={() => {
          void create();
        }}
      >
        <Plus size={18} strokeWidth={1.75} aria-hidden />
        <span className="new-document-label">New document</span>
      </button>
      {message !== null && (
        <p role="alert" className="error new-document-alert">
          {message}
        </p>
      )}
    </div>
  );
}
