import { MAX_BODY } from '@coauthor/editor/comments';
import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { useUiStore } from '../ui-store';

/**
 * Writing a comment: a new thread, a reply or an edit (comments design, 4.10c). Its text is a
 * draft in the UI store, so it stays until posted or cancelled while the document is open.
 * Ctrl/Cmd+Enter posts and Escape cancels; `onSubmit` returns false when the post was refused,
 * and the text then stays.
 */
export function CommentComposer({
  label,
  draftKey,
  submitLabel,
  onSubmit,
  onCancel,
  placeholder = label,
  autoFocus = false,
  onFocusChange,
}: {
  label: string;
  placeholder?: string;
  draftKey: string;
  submitLabel: string;
  onSubmit: (body: string) => boolean;
  onCancel: () => void;
  autoFocus?: boolean;
  /**
   * False once it has taken focus; true when it goes away with focus in it, so that it takes
   * focus again where it next shows.
   */
  onFocusChange?: (focused: boolean) => void;
}) {
  const id = useId();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const focusChange = useRef(onFocusChange);
  useEffect(() => {
    focusChange.current = onFocusChange;
  });
  useEffect(() => {
    const text = textRef.current;
    return () => {
      if (text !== null && text.ownerDocument.activeElement === text) focusChange.current?.(true);
    };
  }, []);
  // Not autoFocus, which scrolls to where it is before it is placed beside its text: the top of
  // the page. It is brought into view once it is placed, which what holds it does as it is drawn.
  const takesFocus = useRef(autoFocus);
  useLayoutEffect(() => {
    if (takesFocus.current) textRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const text = textRef.current;
    // jsdom has no scrollIntoView.
    if (takesFocus.current && text !== null && 'scrollIntoView' in text) {
      text.scrollIntoView({ block: 'nearest' });
    }
  }, []);
  const draft = useUiStore((state) => state.comments.drafts[draftKey] ?? '');
  const setDraft = useUiStore((state) => state.setDraft);
  const blank = draft.trim() === '';

  const submit = () => {
    if (blank) return;
    if (onSubmit(draft.trim())) setDraft(draftKey, null);
  };
  const cancel = () => {
    setDraft(draftKey, null);
    onCancel();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      // Not to the thread or the page: Escape here is about this text.
      event.stopPropagation();
      cancel();
    }
  };

  return (
    <form
      className="form comment-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea
        id={id}
        rows={2}
        maxLength={MAX_BODY}
        placeholder={placeholder}
        value={draft}
        ref={textRef}
        onFocus={() => onFocusChange?.(false)}
        onChange={(event) => {
          setDraft(draftKey, event.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="comment-composer-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={blank}>
          {submitLabel}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
