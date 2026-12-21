/**
 * How long a document's title may be, in code points: the database's
 * `check (char_length(title) <= 500)` on `documents.title`.
 */
export const MAX_TITLE_LENGTH = 500;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * `title` cut to at most `max` code points (the title limit unless given), only ever between two characters as
 * a person sees them, so an emoji (joined ones and flags too) or a letter with its accents
 * is kept or dropped whole.
 */
export function limitTitle(title: string, max: number = MAX_TITLE_LENGTH): string {
  // Each code point is one or two UTF-16 units, so this many units is always within the limit.
  if (title.length <= max) return title;
  let kept = 0;
  for (const { segment, index } of graphemes.segment(title)) {
    const size = Array.from(segment).length;
    if (kept + size > max) {
      // Not even the first character fits (hundreds of stacked accents): cut it by code point
      // rather than lose the whole title.
      if (index === 0) return Array.from(title).slice(0, max).join('');
      return title.slice(0, index);
    }
    kept += size;
  }
  return title;
}
