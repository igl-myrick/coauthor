import type { Uuid } from '@coauthor/shared';
import { renameDocument, type LocalDatabase } from '@coauthor/sync';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { displayTitle } from '../documents/display-title';
import './TitleField.css';

/** How long after the last keystroke the title is written. */
export const RENAME_DELAY_MS = 500;

/** The `documents.title` limit (`char_length(title) <= 500`). */
const MAX_TITLE_LENGTH = 500;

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
  const pending = useRef<{ value: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const latest = useRef({ db, documentId, title });
  useEffect(() => {
    latest.current = { db, documentId, title };
  }, [db, documentId, title]);

  const flush = () => {
    const write = pending.current;
    if (write === null) return;
    clearTimeout(write.timer);
    pending.current = null;
    const { db: database, documentId: id, title: stored } = latest.current;
    if (write.value === stored) return;
    renameDocument(database, id, write.value).catch((error: unknown) => {
      // Signed out in another tab: the signed-in guard takes over. The typed value stays.
      console.warn('Renaming the document failed', error);
    });
  };

  // Leaving the page writes what is still waiting.
  useEffect(() => flush, []);

  // When the row's title changes (our write landed, or a pulled rename) and the user isn't
  // typing, the field shows the row again.
  if (title !== seenTitle) {
    setSeenTitle(title);
    if (!focused) setDraft(null);
  }

  if (!editable) return <h1 className="title-field title-field-heading">{displayTitle(title)}</h1>;

  // While a draft exists, what was typed stays put even if a pulled rename arrives.
  const value = draft ?? title;

  const onChange = (next: string) => {
    const limited = next.slice(0, MAX_TITLE_LENGTH);
    setDraft(limited);
    if (pending.current !== null) clearTimeout(pending.current.timer);
    pending.current = { value: limited, timer: setTimeout(flush, RENAME_DELAY_MS) };
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    flush();
    onEnter?.();
  };

  return (
    <input
      className="title-field title-field-input"
      aria-label="Title"
      placeholder="Untitled document"
      maxLength={MAX_TITLE_LENGTH}
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
        flush();
        if (draft === title) setDraft(null);
      }}
      onKeyDown={onKeyDown}
    />
  );
}
