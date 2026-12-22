import {
  editOrigin,
  newlyDetached,
  onceRecorded,
  readThreads,
  threadPlacements,
  type Placement,
} from '@coauthor/editor/comments';
import type { Editor } from '@tiptap/react';
import { useEffect, useState } from 'react';
import type * as Y from 'yjs';

type Placements = ReadonlyMap<string, Placement>;
type Transaction = Parameters<typeof editOrigin>[0];

/** How long the notice stays (4.10f). */
export const LOST_NOTICE_MS = 8000;

type Notice = {
  count: number;
  /** What this person did that detached them, which Undo takes back. */
  cause: 'own' | 'undo' | 'redo';
};

/**
 * "Thread moved to Lost. Undo" (4.10f, "When your edit detaches threads"): shown when this
 * person's own edit, undo or redo detaches unresolved threads, never for others' edits (a resolved
 * thread stays under Resolved). Its Undo takes back
 * that change: an undo for an edit or a redo, a redo for an undo. It goes after
 * `LOST_NOTICE_MS`, on Undo, and as soon as this person changes the text again; others' edits
 * don't end it, since undo only ever takes back this person's own.
 */
export function useLostNotice(
  editor: Editor | null,
  /** The comments doc; null, like the editor, for no notices. */
  comments: Y.Doc | null,
): { count: number; undo: () => void; dismiss: () => void } | null {
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    if (editor === null || comments === null) return;
    // Each change is compared with where the threads were just before it, once it has landed:
    // the tracker detaches typed-over text in a step of its own, reported before the change is.
    const changes: { origin: NonNullable<ReturnType<typeof editOrigin>>; before: Placements }[] =
      [];
    let cancel = () => {};
    const onBefore = ({ transaction }: { transaction: Transaction }) => {
      const origin = editOrigin(transaction, editor.state);
      if (origin === null) return;
      changes.push({ origin, before: threadPlacements(editor.state) });
      // A change of this person's own ends the notice; setting null again doesn't re-render.
      if (origin !== 'others') setNotice(null);
    };
    const onAfter = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      const change = changes.pop();
      if (change === undefined || change.origin === 'others') return;
      const { origin, before } = change;
      cancel();
      cancel = onceRecorded(editor.state, () => {
        const gone = new Set(newlyDetached(before, threadPlacements(editor.state)));
        if (gone.size === 0) return;
        const count = readThreads(comments).filter(
          ({ id, resolved }) => resolved === null && gone.has(id),
        ).length;
        if (count > 0) setNotice({ count, cause: origin });
      });
    };
    editor.on('beforeTransaction', onBefore);
    editor.on('transaction', onAfter);
    return () => {
      cancel();
      editor.off('beforeTransaction', onBefore);
      editor.off('transaction', onAfter);
    };
  }, [editor, comments]);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => {
      setNotice(null);
    }, LOST_NOTICE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);

  if (notice === null || editor === null) return null;
  return {
    count: notice.count,
    undo: () => {
      setNotice(null);
      // Back to the text: the button that was clicked goes with the notice.
      if (notice.cause === 'undo') editor.commands.redo();
      else editor.commands.undo();
      editor.view.focus();
    },
    dismiss: () => {
      setNotice(null);
    },
  };
}
