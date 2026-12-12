// Reading theme values out of CSS text, and WCAG 2.1 contrast, for the CSS tests.

/** The value a top-level rule whose whole selector is `selector` gives `name`. */
export function valueIn(css: string, selector: string, name: string): string {
  const start = css.indexOf(`\n\n${selector} {`);
  const body = css.slice(start, css.indexOf('}', start));
  const value = new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1];
  if (value === undefined) throw new Error(`${selector} does not set ${name}`);
  return value.trim();
}

/** WCAG 2.1 relative luminance of a #rrggbb color. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio of two #rrggbb colors. */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}
