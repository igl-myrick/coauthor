import {
  PRESET_COLORS,
  parseStoredColor,
  toStoredColor,
  type PresetColor,
  type StoredColor,
} from '@coauthor/editor';
import { Baseline, Check, Highlighter } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { assignRef } from '../shell/assign-ref';
import { ToolbarPopover } from './ToolbarPopover';
import './ColorPicker.css';

const capitalized = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** The CSS a stored color shows as in this theme; null for none or an unknown preset. */
function cssColor(kind: 'text' | 'highlight', color: StoredColor | null): string | null {
  const parsed = parseStoredColor(color);
  if (parsed === null) return null;
  if (parsed.kind === 'custom') return parsed.hex;
  return parsed.known ? `var(--co-${kind}-${parsed.name})` : null;
}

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
          />
        </ToolbarPopover>
      )}
    </>
  );
}

function ColorChoices({
  kind,
  label,
  current,
  onPick,
  onClear,
}: {
  kind: 'text' | 'highlight';
  label: string;
  current: StoredColor | null;
  onPick: (color: StoredColor) => void;
  onClear: () => void;
}) {
  const parsed = parseStoredColor(current);
  const checked: PresetColor | null =
    parsed?.kind === 'preset' && parsed.known ? (parsed.name as PresetColor) : null;
  const swatchRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const customRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(() =>
    Math.max(0, checked === null ? 0 : PRESET_COLORS.indexOf(checked)),
  );
  // The latest callback, for the native listener below.
  const onPickRef = useRef(onPick);
  useEffect(() => {
    onPickRef.current = onPick;
  }, [onPick]);

  useEffect(() => {
    swatchRefs.current[focused]?.focus();
  }, [focused]);

  // Only `change` (the picker closed), never `input`: dragging would write hundreds of
  // changes. React's onChange fires on every input, so this listens natively.
  useEffect(() => {
    const input = customRef.current;
    if (input === null) return;
    const onChange = () => {
      const color = toStoredColor(input.value.toLowerCase());
      if (color !== null) onPickRef.current(color);
    };
    input.addEventListener('change', onChange);
    return () => {
      input.removeEventListener('change', onChange);
    };
  }, []);

  const onSwatchKeyDown = (event: KeyboardEvent, index: number) => {
    const count = PRESET_COLORS.length;
    const moves: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowDown: index + 1,
      ArrowLeft: index - 1,
      ArrowUp: index - 1,
      Home: 0,
      End: count - 1,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setFocused((next + count) % count);
  };

  return (
    <div className="color-choices">
      <div role="radiogroup" aria-label={label} className="color-swatches">
        {PRESET_COLORS.map((name, index) => (
          <button
            key={name}
            ref={(element) => {
              swatchRefs.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-label={capitalized(name)}
            title={capitalized(name)}
            aria-checked={checked === name}
            tabIndex={index === focused ? 0 : -1}
            className="color-swatch"
            data-kind={kind}
            style={{ '--swatch': `var(--co-${kind}-${name})` } as CSSProperties}
            onKeyDown={(event) => {
              onSwatchKeyDown(event, index);
            }}
            onClick={() => {
              onPick(`preset:${name}`);
            }}
          >
            {kind === 'text' && <span aria-hidden>A</span>}
            {checked === name && (
              <Check className="color-swatch-check" size={14} strokeWidth={2} aria-hidden />
            )}
          </button>
        ))}
      </div>
      <div className="color-choices-row">
        <button type="button" className="btn btn-ghost" onClick={onClear}>
          None
        </button>
        <label className="color-custom">
          <span aria-hidden>Custom…</span>
          <input
            ref={customRef}
            type="color"
            aria-label="Custom color"
            defaultValue={parsed?.kind === 'custom' ? parsed.hex : '#000000'}
          />
        </label>
      </div>
    </div>
  );
}
