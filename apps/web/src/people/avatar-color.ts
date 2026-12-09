import { PRESET_COLORS, type PresetColor } from '@coauthor/editor';
import type { Uuid } from '@coauthor/shared';

/**
 * A person's color: one of the eight presets, picked by a stable hash (FNV-1a, 32-bit) of
 * their ID, so they have the same color everywhere (and 4.1's cursors can reuse it).
 */
export function avatarColor(id: Uuid): PresetColor {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return PRESET_COLORS[hash % PRESET_COLORS.length] ?? 'gray';
}

/** The first letters of the first and last words of a name, uppercased. */
export function initials(displayName: string): string {
  const words = displayName.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (first === undefined) return '';
  const letter = (word: string) => (Array.from(word)[0] ?? '').toLocaleUpperCase();
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return letter(first) + (last === undefined ? '' : letter(last));
}
