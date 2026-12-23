import {
  PRESET_COLORS,
  parseStoredColor,
  toStoredColor,
  type PresetColor,
  type StoredColor,
} from '@coauthor/editor';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { shownColor } from './shown-color';

const capitalized = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** What a color picker's panel holds: the presets, None, and a custom color. */
export function ColorChoices({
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
  // The input says nothing when the color picked is the one it had, so it has the one that shows:
  // starting at black, picking black would do nothing.
  const [customStart] = useState(() => shownColor(kind, current));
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
            defaultValue={customStart}
          />
        </label>
      </div>
    </div>
  );
}
