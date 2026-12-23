import type { StoredColor } from '@coauthor/editor';
import { Baseline, Highlighter } from 'lucide-react';
import { useCallback, useRef, useState, type Ref } from 'react';
import { assignRef } from '../shell/assign-ref';
import { ColorChoices } from './ColorChoices';
import { cssColor } from './shown-color';
import { ToolbarPopover } from './ToolbarPopover';
import './ColorPicker.css';

/**
 * A toolbar button for text color or highlight, and its picker: the eight presets as one
 * radio group, None, and a custom color (formatting toolbar design, "Color pickers"). The
 * caller runs the command, with focus back in the editor.
 */
export function ColorPicker({
  kind,
  current,
  onPick,
  onClear,
  buttonRef,
  tabIndex,
  keyShortcuts,
}: {
  kind: 'text' | 'highlight';
  current: StoredColor | null;
  onPick: (color: StoredColor) => void;
  onClear: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
  tabIndex?: number;
  keyShortcuts?: string;
}) {
  const label = kind === 'text' ? 'Text color' : 'Highlight';
  const Icon = kind === 'text' ? Baseline : Highlighter;
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const shown = cssColor(kind, current);

  const setButton = useCallback(
    (element: HTMLButtonElement | null) => {
      anchorRef.current = element;
      assignRef(buttonRef, element);
    },
    [buttonRef],
  );

  return (
    <>
      <button
        ref={setButton}
        type="button"
        className="btn btn-ghost btn-icon color-picker-button"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-keyshortcuts={keyShortcuts}
        tabIndex={tabIndex}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <Icon size={18} strokeWidth={1.75} aria-hidden />
        <span
          className="color-picker-bar"
          aria-hidden
          style={shown === null ? undefined : { background: shown }}
        />
      </button>
      {open && (
        <ToolbarPopover
          anchorRef={anchorRef}
          label={label}
          onDismiss={() => {
            setOpen(false);
          }}
        >
          <ColorChoices
            kind={kind}
            label={label}
            current={current}
            onPick={(color) => {
              setOpen(false);
              onPick(color);
            }}
            onClear={() => {
              setOpen(false);
              onClear();
            }}
            onCancel={() => {
              setOpen(false);
              anchorRef.current?.focus();
            }}
          />
        </ToolbarPopover>
      )}
    </>
  );
}
