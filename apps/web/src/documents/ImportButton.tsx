import { FileUp } from 'lucide-react';
import { useRef } from 'react';
import { useImportDocument } from './use-import-document';
import './NewDocumentButton.css';

/**
 * Import (import/export design, "Import"): beside New document in the rail, the phone's drawer
 * and the empty state, with the same layout (`NewDocumentButton.css`). It opens a file picker
 * for an HTML file; a failed import says so under it.
 */
export function ImportButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const { importFile, pending, message } = useImportDocument();
  const input = useRef<HTMLInputElement>(null);

  return (
    <div className="new-document-wrap" data-icon-only={iconOnly}>
      <button
        type="button"
        className="btn btn-ghost new-document"
        aria-disabled={pending}
        onClick={() => {
          if (!pending) input.current?.click();
        }}
      >
        <FileUp size={18} strokeWidth={1.75} aria-hidden />
        <span className="new-document-label">{pending ? 'Importing…' : 'Import'}</span>
      </button>
      <input
        ref={input}
        type="file"
        accept=".html,.htm,text/html"
        hidden
        tabIndex={-1}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          // Cleared, so choosing the same file again imports it again.
          event.currentTarget.value = '';
          if (file !== undefined) void importFile(file);
        }}
      />
      {message !== null && (
        <p role="alert" className="error new-document-alert">
          {message}
        </p>
      )}
    </div>
  );
}
