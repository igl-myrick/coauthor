import { normalizeCssColor, parseStoredColor, type StoredColor } from '@coauthor/editor';

type Kind = 'text' | 'highlight';

/** The theme property a known preset shows as; null for none, an unknown preset or a custom color. */
function presetProperty(kind: Kind, color: StoredColor | null): string | null {
  const parsed = parseStoredColor(color);
  return parsed?.kind === 'preset' && parsed.known ? `--co-${kind}-${parsed.name}` : null;
}

/** The CSS a stored color shows as in this theme; null for none or an unknown preset. */
export function cssColor(kind: Kind, color: StoredColor | null): string | null {
  const parsed = parseStoredColor(color);
  if (parsed === null) return null;
  if (parsed.kind === 'custom') return parsed.hex;
  const property = presetProperty(kind, color);
  return property === null ? null : `var(${property})`;
}

/**
 * The `#rrggbb` that text or a highlight shows as in this theme. With no color, or a preset this
 * version doesn't know, that is the page's own text color or background.
 */
export function shownColor(kind: Kind, color: StoredColor | null): string {
  const parsed = parseStoredColor(color);
  if (parsed?.kind === 'custom') return parsed.hex;
  const property =
    presetProperty(kind, color) ?? (kind === 'text' ? '--co-page-color' : '--co-page-bg');
  const value = getComputedStyle(document.documentElement).getPropertyValue(property);
  // Normalized: a production build may shorten `#ffffff` to `#fff`.
  return normalizeCssColor(value) ?? '#000000';
}
