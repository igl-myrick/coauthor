import { Highlight } from '@tiptap/extension-highlight';
import { parseColorAttribute, renderColorAttribute, type ColorElement } from './color-attribute';
import { toStoredColor, type StoredColor } from './colors';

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

  addCommands() {
    return {
      ...this.parent?.(),
      setHighlightColor:
        (color: string) =>
        ({ commands }) => {
          const stored = toStoredColor(color);
          return stored === null ? false : commands.setMark(this.name, { color: stored });
        },
    };
  },
});
