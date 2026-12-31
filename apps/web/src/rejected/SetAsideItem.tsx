import type { Uuid } from '@coauthor/shared';
import { discardSetAside, type LocalDatabase, type RefusedEdits } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useId, useRef, useState } from 'react';
import { displayTitle } from '../documents/display-title';
import { CopyRefusedError } from '../editor/make-copy';
import { useOnline } from '../net/use-online';
import { ConfirmDialog } from '../sharing/ConfirmDialog';
import { shortDateTime } from '../sharing/short-date';
import { saveAsNewDocument } from './save-set-aside';

/**
 * One line of the "Not saved" dialog for edits the server refused (refused edits design, §5):
 * what wasn't saved and why. Edits with a kept copy have their own buttons, to save it as a new
 * document or discard it.
 */
export function SetAsideItem({
  db,
  supabase,
  hasSession,
  edits,
  title,
  trashed,
  dated,
  announce,
  announceHere,
  onSaved,
  fallbackFocus,
}: {
  db: LocalDatabase;
  supabase: SupabaseClient;
  hasSession: boolean;
  edits: RefusedEdits;
  /** The document's, as stored. */
  title: string;
  /** The document is in Trash, and one in Trash can't be copied (spec §7.3). */
  trashed: boolean;
  /** Says when the edits were set aside, to tell this copy from another of the document. */
  dated: boolean;
  /** Says something that the dialog may close after. */
  announce: (text: string) => void;
  /** Says something in the dialog only. */
  announceHere: (text: string) => void;
  /** The copy is a document now. Called even if this item has gone by then. */
  onSaved: (copyId: Uuid) => void;
  /** Takes focus after the confirmation when the Discard button has gone. */
  fallbackFocus: () => HTMLElement | null;
}) {
  const online = useOnline();
  const id = useId();
  const hintId = `${id}-hint`;
  // What the buttons are for: another copy's have the same names.
  const about = `${id}-what ${id}-why`;
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A ref as well as state: a second press in the same event must see the first.
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const hint = trashed
    ? "You can't save this while the document is in Trash"
    : !online
      ? 'You need to be online to save this'
      : !hasSession
        ? 'Sign in again to save this'
        : null;

  const save = async () => {
    if (running.current || hint !== null) return;
    running.current = true;
    setSaving(true);
    setProblem(null);
    announceHere('Saving as a new document');
    try {
      const copyId = await saveAsNewDocument({ db, supabase, edits, title });
      if (copyId !== null) onSaved(copyId);
    } catch (error) {
      const refused = error instanceof CopyRefusedError;
      if (!refused) console.warn('Saving refused edits as a new document failed', error);
      if (mounted.current) {
        setProblem(
          refused
            ? 'The owner has turned off copying'
            : "Couldn't save this. Check your connection and try again.",
        );
      }
    } finally {
      running.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  const discard = async () => {
    setConfirming(false);
    setProblem(null);
    try {
      await discardSetAside(db, [edits.id]);
      announce('Discarded');
    } catch (error) {
      console.warn('Discarding refused edits failed', error);
      if (mounted.current) setProblem("Couldn't discard this. Try again.");
    }
  };

  return (
    <li>
      <p id={`${id}-what`}>{whatFor(edits)}</p>
      <p id={`${id}-why`} className="not-saved-dialog-why">
        {whyFor(edits)}
        {dated && ` ${setAsideAt(edits)}`}
      </p>
      {edits.copy !== null && (
        <>
          <div className="not-saved-dialog-item-actions">
            {/* `aria-disabled`, so the buttons keep focus, and the hint can be heard. */}
            <button
              type="button"
              className="btn"
              aria-disabled={saving}
              aria-describedby={about}
              onClick={() => {
                if (!running.current) setConfirming(true);
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={saving || hint !== null}
              aria-describedby={hint === null ? about : `${about} ${hintId}`}
              onClick={() => void save()}
            >
              Save as a new document
            </button>
          </div>
          {hint !== null && (
            <p id={hintId} className="not-saved-dialog-why">
              {hint}
            </p>
          )}
          {problem !== null && (
            <p className="not-saved-dialog-problem" role="alert">
              {problem}
            </p>
          )}
        </>
      )}
      {confirming && (
        <ConfirmDialog
          title={`Discard your changes to "${displayTitle(title)}"?`}
          body={<p>This can&apos;t be undone.</p>}
          confirmLabel="Discard"
          tone="danger"
          onCancel={() => {
            setConfirming(false);
          }}
          onConfirm={() => void discard()}
          fallbackFocus={fallbackFocus}
        />
      )}
    </li>
  );
}

function setAsideAt({ refusedAt }: RefusedEdits): string {
  const when = shortDateTime(refusedAt, new Date());
  // Some locales write the time as "3:05 p.m.", which already ends the sentence.
  return `Set aside ${when}${when.endsWith('.') ? '' : '.'}`;
}

function whatFor({ kind, comments }: RefusedEdits): string {
  if (kind === 'content') return "Couldn't save your offline changes to this document.";
  if (comments === 0) return "Couldn't save your changes to comments.";
  return comments === 1 ? "Couldn't save 1 comment." : `Couldn't save ${comments} comments.`;
}

function whyFor({ kind, role, copy }: RefusedEdits): string {
  const changed = `Your role was changed to ${role}.`;
  return kind === 'content' && copy === null
    ? `${changed} The owner has turned off copying, so your changes can't be saved as a new document.`
    : changed;
}
