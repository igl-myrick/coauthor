// Small CSS color syntax helpers shared by the color parsers. Internal to this package.

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** sRGB channels in 0–1 (clamped) to lowercase `#rrggbb`. */
export function channelsToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((c) =>
        Math.round(clamp01(c) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

/** Reads a number, or a percentage scaled so that 100% is `percentScale`; `null` if malformed. */
export function parseNumberOrPercent(token: string, percentScale: number): number | null {
  const isPercent = token.endsWith('%');
  const text = isPercent ? token.slice(0, -1) : token;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  return isPercent ? (value / 100) * percentScale : value;
}

/** Reads an alpha component (number or percentage), clamped to 0–1; `null` if malformed. */
export function parseAlpha(token: string): number | null {
  const value = parseNumberOrPercent(token, 1);
  return value === null ? null : clamp01(value);
}

/**
 * Splits the inside of a CSS color function into three components and an optional alpha.
 * Accepts the space syntax `a b c / alpha` and, when `allowCommas`, the legacy `a, b, c[, alpha]`.
 */
export function splitColorArgs(
  inner: string,
  allowCommas: boolean,
): { parts: [string, string, string]; alpha: string | null } | null {
  const trimmed = inner.trim();
  if (trimmed.includes(',')) {
    if (!allowCommas) return null;
    const parts = trimmed.split(',').map((p) => p.trim());
    if (parts.some((p) => p === '' || /\s/.test(p))) return null;
    const [a, b, c, alpha] = parts;
    if (a === undefined || b === undefined || c === undefined || parts.length > 4) return null;
    return { parts: [a, b, c], alpha: alpha ?? null };
  }
  const [main, alpha, ...rest] = trimmed.split('/');
  if (main === undefined || rest.length > 0) return null;
  const parts = main.trim().split(/\s+/);
  const [a, b, c] = parts;
  if (a === undefined || b === undefined || c === undefined || parts.length !== 3) return null;
  if (alpha === undefined) return { parts: [a, b, c], alpha: null };
  const alphaToken = alpha.trim();
  if (alphaToken === '' || /\s/.test(alphaToken)) return null;
  return { parts: [a, b, c], alpha: alphaToken };
}
