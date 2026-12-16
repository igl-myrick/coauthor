import { ConfirmDialog } from '../sharing/ConfirmDialog';
import type { DocumentListItem } from './document-list';
import { displayTitle } from './display-title';
import { TRASH_DAYS } from './document-lists';
import type { ConfirmedAction } from './use-row-actions';

/** Asks before a document moves to Trash or is deleted forever (Trash design, "Row menus"). */
export function ConfirmRowAction({
  action,
  item,
  onConfirm,
  onCancel,
  fallbackFocus,
}: {
  action: ConfirmedAction;
  item: DocumentListItem;
  onConfirm: () => void;
  onCancel: () => void;
  /** Takes focus when the row that opened the dialog is gone. */
  fallbackFocus: () => HTMLElement | null;
}) {
  const title = displayTitle(item.title);
  const shared = { onConfirm, onCancel, fallbackFocus };
  if (action === 'purge') {
    return (
      <ConfirmDialog
        title={`Delete "${title}" forever?`}
        body={<p>It will be deleted for everyone, on every device. This can&apos;t be undone.</p>}
        confirmLabel="Delete forever"
        tone="danger"
        {...shared}
      />
    );
  }
  return (
    <ConfirmDialog
      title={`Move "${title}" to Trash?`}
      body={
        <>
          {item.collaborators.length > 0 && (
            <p>
              People you&apos;ve shared it with won&apos;t be able to open it unless you restore it.
            </p>
          )}
          <p>{`You can restore it within ${TRASH_DAYS} days. After that, it's deleted forever.`}</p>
        </>
      }
      confirmLabel="Move to trash"
      tone="primary"
      {...shared}
    />
  );
}
