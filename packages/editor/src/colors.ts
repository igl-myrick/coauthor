import { parseColorFunction } from './css-color-functions';
import { CSS_NAMED_COLORS } from './css-named-colors';
import { channelsToHex, parseAlpha, parseNumberOrPercent, splitColorArgs } from './css-syntax';

/** The preset colors offered for text and highlight, in display order. Renaming one needs a migration plan. */
export const PRESET_COLORS = [
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'gray',
] as const;

export type PresetColor = (typeof PRESET_COLORS)[number];

/** A color as stored in a document: a preset by name, or a custom lowercase `#rrggbb`. */
export type StoredColor = `preset:${string}` | `#${string}`;

export type ParsedColor =
  { kind: 'preset'; name: string; known: boolean } | { kind: 'custom'; hex: string };

const PRESET_PATTERN = /^preset:([a-z]+)$/;
const HEX_PATTERN = /^#[0-9a-f]{6}$/;

function isPresetColor(name: string): name is PresetColor {
  return (PRESET_COLORS as readonly string[]).includes(name);
}

/** Reads a stored color. A well-formed preset this version doesn't know is valid, with `known: false`. */
export function parseStoredColor(value: unknown): ParsedColor | null {
  if (typeof value !== 'string') return null;
  const name = PRESET_PATTERN.exec(value)?.[1];
  if (name !== undefined) return { kind: 'preset', name, known: isPresetColor(name) };
  if (HEX_PATTERN.test(value)) return { kind: 'custom', hex: value };
  return null;
}

/** Returns the value if it is already a valid stored color, otherwise `null`. */
export function toStoredColor(value: string): StoredColor | null {
  return parseStoredColor(value) === null ? null : (value as StoredColor);
}

function parseHex(css: string): string | null {
  const digits = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(css)?.[1];
  if (digits === undefined) return null;
  const full = digits.length <= 4 ? [...digits].map((d) => d + d).join('') : digits;
  if (full.length === 8 && full.slice(6) === '00') return null;
  return '#' + full.slice(0, 6);
}

function parseRgb(css: string): string | null {
  const inner = /^rgba?\((.*)\)$/.exec(css)?.[1];
  if (inner === undefined) return null;
  const args = splitColorArgs(inner, true);
  if (args === null) return null;
  if (args.alpha !== null) {
    const alpha = parseAlpha(args.alpha);
    if (alpha === null || alpha === 0) return null;
  }
  const channels = args.parts.map((p) => parseNumberOrPercent(p, 255));
  const [r, g, b] = channels;
  if (r == null || g == null || b == null) return null;
  return channelsToHex(r / 255, g / 255, b / 255);
}

/**
 * Normalizes a pasted or imported CSS color to lowercase `#rrggbb`, or `null` when it can't be
 * shown as one: fully transparent, a keyword like `inherit`, or an unsupported form.
 */
export function normalizeCssColor(css: string): string | null {
  const value = css.trim().toLowerCase();
  if (value.startsWith('#')) return parseHex(value);
  if (value.startsWith('rgb')) return parseRgb(value);
  if (value.includes('(')) {
    const rgb = parseColorFunction(value);
    return rgb === null ? null : channelsToHex(...rgb);
  }
  return Object.hasOwn(CSS_NAMED_COLORS, value) ? (CSS_NAMED_COLORS[value] ?? null) : null;
}

/**
 * Each preset's value in the light theme (`coauthor-light` in apps/web's theme.css, kept equal
 * by a test there). Export writes these, since exported HTML and printed pages are read on
 * white (design system §3.8).
 */
export const PRESET_LIGHT_HEX: {
  readonly text: Readonly<Record<PresetColor, string>>;
  readonly highlight: Readonly<Record<PresetColor, string>>;
} = {
  text: {
    red: '#c62828',
    orange: '#b45309',
    yellow: '#8d6a00',
    green: '#2e7d32',
    blue: '#1d5fc7',
    purple: '#7b3fc4',
    pink: '#c2185b',
    gray: '#5f6368',
  },
  highlight: {
    red: '#ffd6d1',
    orange: '#ffe0bf',
    yellow: '#fff1a8',
    green: '#d3f2d0',
    blue: '#d4e5ff',
    purple: '#e8dcff',
    pink: '#ffd9ea',
    gray: '#e6e7ea',
  },
};
