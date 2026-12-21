import type { Uuid } from '@coauthor/shared';
import { renameDocument, type LocalDatabase } from '@coauthor/sync';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { displayTitle } from '../documents/display-title';
import { fitTitleEdit } from './fit-title-edit';
import './TitleField.css';

/** How long after the last keystroke the title is written. */
export const RENAME_DELAY_MS = 500;

/**
 * The document's title: an input for editors and owners, a heading otherwise. A rename is
 * written through `packages/sync` after a pause in typing, and at once on blur, Enter and
 * unmount, so one burst of typing queues one change rather than one per keystroke.
 */
export function TitleField({
  db,
  documentId,
  title,
  editable,
  onEnter,
}: {
  db: LocalDatabase;
  documentId: Uuid;
  /** The document row's current title. */
  title: string;
  editable: boolean;
  onEnter?: () => void;
}) {
  // What the user typed and hasn't seen stored yet; `null` shows the row's title.
  const [draft, setDraft] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [seenTitle, setSeenTitle] = useState(title);
  const [seenEditable, setSeenEditable] = useState(editable);
  // While an input method is composing (Japanese, Chinese, Korean), cutting could replace the
  // candidate being chosen, so the field waits for the text to be confirmed.
  const composing = useRef(false);
  // The title as it was when composing started, to fit what it confirms.
  const beforeComposing = useRef('');
  // Where the cursor goes after an edit was cut (a new object each time, so it re-renders).
  const [caret, setCaret] = useState<{ at: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (caret !== null) inputRef.current?.setSelectionRange(caret.at, caret.at);
  }, [caret]);
  const pending = useRef<{ value: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const latest = useRef({ db, documentId, title });
  useEffect(() => {
    latest.current = { db, documentId, title };
  }, [db, documentId, title]);

  /** Writes what is waiting; returns whether a rename was sent. */
  const flush = (): boolean => {
    const write = pending.current;
    if (write === null) return false;
    clearTimeout(write.timer);
    pending.current = null;
    const { db: database, documentId: id, title: stored } = latest.current;
    if (write.value === stored) return false;
    renameDocument(database, id, write.value).catch((error: unknown) => {
      // Signed out in another tab: the signed-in guard takes over. The typed value stays.
      console.warn('Renaming the document failed', error);
    });
    return true;
  };

  // Leaving the page writes what is still waiting.
  useEffect(
    () => () => {
      flush();
    },
    [],
  );

  // Losing edit rights drops what is waiting: the server would refuse it.
  useEffect(() => {
    if (editable || pending.current === null) return;
    clearTimeout(pending.current.timer);
    pending.current = null;
  }, [editable]);

  // When the row's title changes (our write landed, or a pulled rename) and the user isn't
  // typing, the field shows the row again.
  if (title !== seenTitle) {
    setSeenTitle(title);
    if (!focused) setDraft(null);
  }
  // The input goes away without a blur when edit rights are lost; start afresh if they return.
  if (editable !== seenEditable) {
    setSeenEditable(editable);
    if (!editable) {
      setFocused(false);
      setDraft(null);
    }
  }

  if (!editable)
    return (
      <h1 className="title-field title-field-heading" dir="auto">
        {displayTitle(title)}
      </h1>
    );

  // While a draft exists, what was typed stays put even if a pulled rename arrives.
  const value = draft ?? title;

  const onChange = (next: string, before: string) => {
    // What is written is always within the limit, even mid-composition.
    const fitted = fitTitleEdit(before, next);
    if (composing.current) setDraft(next);
    else {
      setDraft(fitted.value);
      if (fitted.caret !== null) setCaret({ at: fitted.caret });
    }
    if (pending.current !== null) clearTimeout(pending.current.timer);
    pending.current = { value: fitted.value, timer: setTimeout(flush, RENAME_DELAY_MS) };
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter also confirms an input method's candidate (Japanese, Chinese, Korean).
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    flush();
    onEnter?.();
  };

  return (
    <input
      className="title-field title-field-input"
      aria-label="Title"
      // Right-to-left titles (Arabic, Hebrew) take their direction from their own text.
      dir="auto"
      placeholder="Untitled document"
      ref={inputRef}
      value={value}
      onChange={(event) => {
        onChange(event.target.value, composing.current ? beforeComposing.current : value);
      }}
      onCompositionStart={() => {
        composing.current = true;
        beforeComposing.current = value;
      }}
      onCompositionEnd={(event) => {
        composing.current = false;
        onChange(event.currentTarget.value, beforeComposing.current);
      }}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
        // Leaving ends composing even if the input method never said so; the field then shows
        // what is written, which is always within the limit.
        composing.current = false;
        const written = pending.current?.value ?? null;
        // Nothing sent: show the row (it may have been renamed meanwhile). Sent: what was
        // written stays until the write lands, or stays put if it fails.
        if (!flush()) setDraft(null);
        else setDraft(written);
      }}
      onKeyDown={onKeyDown}
    />
  );
}
