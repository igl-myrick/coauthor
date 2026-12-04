import { Highlight } from '@tiptap/extension-highlight';
import { parseColorAttribute, renderColorAttribute, type ColorElement } from './color-attribute';
import { normalizeCssColor, toStoredColor, type StoredColor } from './colors';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    highlightColor: {
      /** Highlights with a stored color (`preset:<name>` or `#rrggbb`); refuses anything else. */
      setHighlightColor: (color: string) => ReturnType;
    };
  }
}

export const parseHighlightColor = (element: ColorElement): StoredColor | null =>
  parseColorAttribute(element, 'data-highlight-color', element.style.backgroundColor);

export const renderHighlightColor = (color: unknown): Record<string, string> =>
  renderColorAttribute(color, 'data-highlight-color', 'background-color');

/** A pasted background (Google Docs, Word) becomes a custom highlight; none becomes no mark. */
const backgroundToHighlight = (value: string): false | { color: StoredColor } => {
  const hex = normalizeCssColor(value);
  const color = hex === null ? null : toStoredColor(hex);
  return color === null ? false : { color };
};

/** True when `attributes` carries no color, or a valid stored one. */
const hasValidColor = (attributes?: { color?: unknown }): boolean =>
  attributes?.color === undefined ||
  attributes.color === null ||
  (typeof attributes.color === 'string' && toStoredColor(attributes.color) !== null);

/** Tiptap's `Highlight` with a `color` attribute: a preset by name, a custom `#rrggbb`, or none. */
export const HighlightColor = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element) => parseHighlightColor(element),
        renderHTML: (attributes) => renderHighlightColor(attributes.color),
      },
    };
  },

  parseHTML() {
    return [
      ...(this.parent?.() ?? []),
      { style: 'background-color', getAttrs: backgroundToHighlight },
      { style: 'background', getAttrs: backgroundToHighlight },
    ];
  },

  addCommands() {
    const parent = this.parent?.();
    return {
      ...parent,
      // The base commands accept any color string; only stored colors may reach a document.
      setHighlight: (attributes) => (props) =>
        hasValidColor(attributes) && (parent?.setHighlight?.(attributes)(props) ?? false),
      toggleHighlight: (attributes) => (props) =>
        hasValidColor(attributes) && (parent?.toggleHighlight?.(attributes)(props) ?? false),
      setHighlightColor:
        (color: string) =>
        ({ commands }) => {
          const stored = toStoredColor(color);
          return stored === null ? false : commands.setMark(this.name, { color: stored });
        },
    };
  },
});
