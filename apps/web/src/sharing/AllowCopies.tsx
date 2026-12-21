import type { Uuid } from '@coauthor/shared';
import { setAllowCopies, type LocalDatabase } from '@coauthor/sync';
import { useId } from 'react';

/**
 * The owner's setting for whether others may make a copy (copies design, "The share dialog
 * checkbox"). Worded so nobody takes it for protection (spec §2). Saved on this device at
 * once; others see it once it reaches the server, which decides each copy.
 */
export function AllowCopies({
  db,
  documentId,
  allowCopies,
}: {
  db: LocalDatabase;
  documentId: Uuid;
  /** The local row's, live. */
  allowCopies: boolean;
}) {
  const hintId = useId();
  return (
    <div>
      <label>
        <input
          type="checkbox"
          checked={allowCopies}
          aria-describedby={hintId}
          onChange={(event) => {
            setAllowCopies(db, documentId, event.target.checked).catch((error: unknown) => {
              // The live row keeps showing what is stored.
              console.warn('Changing whether copies are allowed failed', error);
            });
          }}
        />{' '}
        Let people with access make a copy
      </label>
      <p id={hintId} className="share-dialog-note">
        This only removes &quot;Make a copy&quot;. Anyone who can open the document can still copy
        its text.
      </p>
    </div>
  );
}
