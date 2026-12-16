import type { Editor } from '@tiptap/react';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { applyLink, linkAddress, removeLink } from './link-address';
import { ToolbarPopover } from './ToolbarPopover';
import './LinkPopover.css';

/**
 * The link field under the toolbar's Link button: Apply, and Remove link inside a link
 * (formatting toolbar design, "Link popover"). Every way out calls `onDone`, which closes it.
 */
export function LinkPopover({
  editor,
  anchorRef,
  current,
  onDone,
}: {
  editor: Editor;
  anchorRef: RefObject<HTMLElement | null>;
  /** The link's address at the selection, or null. */
  current: string | null;
  onDone: () => void;
}) {
  const [value, setValue] = useState(current ?? '');
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  const fieldRef = useRef<HTMLInputElement>(null);

  // The panel opened for typing an address, so focus moves into it. Not autoFocus, which runs
  // before the panel shows, when the field can't take focus.
  useEffect(() => {
    fieldRef.current?.focus();
  }, []);

  return (
    <ToolbarPopover
      anchorRef={anchorRef}
      label="Link"
      onDismiss={onDone}
      returnFocus={() => editor.commands.focus()}
    >
      <form
        className="link-popover"
        onSubmit={(event) => {
          event.preventDefault();
          const href = linkAddress(value);
          if (href === null || !applyLink(editor, href, value.trim())) {
            setInvalid(true);
            return;
          }
          onDone();
        }}
      >
        <label className="link-popover-field">
          <span>Link address</span>
          <input
            ref={fieldRef}
            type="text"
            inputMode="url"
            autoComplete="off"
            value={value}
            aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              setInvalid(false);
            }}
          />
        </label>
        {invalid && (
          <p id={errorId} className="link-popover-error">
            Enter a web or email address
          </p>
        )}
        <div className="link-popover-actions">
          {current !== null && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                removeLink(editor);
                onDone();
              }}
            >
              Remove link
            </button>
          )}
          <button type="submit" className="btn btn-primary">
            Apply
          </button>
        </div>
      </form>
    </ToolbarPopover>
  );
}
