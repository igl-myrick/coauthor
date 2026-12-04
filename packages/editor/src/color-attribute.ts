import { normalizeCssColor, parseStoredColor, toStoredColor, type StoredColor } from './colors';

/** The parts of an element the color parsers read, so tests can pass plain objects. */
export type ColorElement = Pick<HTMLElement, 'getAttribute'> & {
  style: Pick<CSSStyleDeclaration, 'color' | 'backgroundColor'>;
};

const PRESET_NAME = /^[a-z]+$/;

/** Reads a preset from `dataAttribute`, else normalizes the inline style color to `#rrggbb`. */
export function parseColorAttribute(
  element: ColorElement,
  dataAttribute: string,
  styleColor: string,
): StoredColor | null {
  const preset = element.getAttribute(dataAttribute);
  if (preset !== null) return PRESET_NAME.test(preset) ? `preset:${preset}` : null;
  const hex = styleColor === '' ? null : normalizeCssColor(styleColor);
  // Checked, not cast: whatever reaches a document must be a valid stored color.
  return hex === null ? null : toStoredColor(hex);
}

/**
 * Presets (known or not) render as a data attribute, styled only by apps that know the preset,
 * so an unknown preset shows no color. Custom colors render as an inline style.
 */
export function renderColorAttribute(
  color: unknown,
  dataAttribute: string,
  cssProperty: string,
): Record<string, string> {
  const parsed = parseStoredColor(color);
  if (parsed === null) return {};
  return parsed.kind === 'preset'
    ? { [dataAttribute]: parsed.name }
    : { style: `${cssProperty}: ${parsed.hex}` };
}
