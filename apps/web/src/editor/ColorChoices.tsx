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

/**
 * What a color picker's panel holds: the presets, None, and a custom color. A preset or None
 * applies at once; a custom color waits for Apply, since the browser's color window has no button
 * of its own that says it is done (maintainer, 2026-12-22).
 */
export function ColorChoices({
  kind,
  label,
  current,
  onPick,
  onClear,
  onCancel,
}: {
  kind: 'text' | 'highlight';
  label: string;
  current: StoredColor | null;
  onPick: (color: StoredColor) => void;
  onClear: () => void;
  /** Closes the panel with nothing changed. */
  onCancel: () => void;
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
  const [picking, setPicking] = useState(false);
  /** How many times the browser's color window has closed on a new color. */
  const [picks, setPicks] = useState(0);
  const applyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (picks > 0) applyRef.current?.focus();
  }, [picks]);

  useEffect(() => {
    swatchRefs.current[focused]?.focus();
  }, [focused]);

  // `change` is the color window closing. React's onChange fires on every `input` too, while a
  // color is being dragged to, so this listens natively.
  useEffect(() => {
    const input = customRef.current;
    if (input === null) return;
    const onChange = () => {
      setPicking(true);
      setPicks((count) => count + 1);
    };
    input.addEventListener('change', onChange);
    return () => {
      input.removeEventListener('change', onChange);
    };
  }, []);

  const apply = () => {
    const color = toStoredColor(customRef.current?.value.toLowerCase() ?? '');
    if (color !== null) onPick(color);
  };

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
            onInput={() => {
              setPicking(true);
            }}
          />
        </label>
      </div>
      {picking && (
        <div className="color-choices-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button ref={applyRef} type="button" className="btn btn-primary" onClick={apply}>
            Apply
          </button>
        </div>
      )}
    </div>
  );
}
