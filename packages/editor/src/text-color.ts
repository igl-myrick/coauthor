import { Extension } from '@tiptap/core';
import { TextStyle } from '@tiptap/extension-text-style';
import { parseColorAttribute, renderColorAttribute, type ColorElement } from './color-attribute';
import { toStoredColor, type StoredColor } from './colors';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    textColor: {
      /** Sets a stored color (`preset:<name>` or `#rrggbb`); refuses anything else. */
      setTextColor: (color: string) => ReturnType;
      unsetTextColor: () => ReturnType;
    };
  }
}

const readTextColor = (element: ColorElement): StoredColor | null =>
  parseColorAttribute(element, 'data-text-color', element.style.color);

/**
 * Pasted black is dropped, so the text follows the theme: Google Docs stamps `color:#000000` on
 * plain text, which would be invisible on the dark page (maintainer, 2026-12-11). A preset in
 * the data attribute wins over the style, so it is never dropped.
 */
export const parseTextColor = (element: ColorElement): StoredColor | null => {
  const color = readTextColor(element);
  return color === '#000000' ? null : color;
};

export const renderTextColor = (color: unknown): Record<string, string> =>
  renderColorAttribute(color, 'data-text-color', 'color');

/**
 * Tiptap's `TextStyle` only parses spans with a `style` attribute. A preset color renders as
 * `<span data-text-color>` with no style, so this also parses those. The mark name is unchanged.
 */
export const TextStyleWithColor = TextStyle.extend({
  parseHTML() {
    return [...(this.parent?.() ?? []), { tag: 'span[data-text-color]', consuming: false }];
  },
});

/** Adds a `color` attribute to the `textStyle` mark: a preset by name or a custom `#rrggbb`. */
export const TextColor = Extension.create<{ keepBlack: boolean }>({
  name: 'textColor',

  addOptions() {
    // Importing coauthor's own export keeps black: someone chose it. It changes only what is
    // read from HTML, never the schema.
    return { keepBlack: false };
  },

  addGlobalAttributes() {
    return [
      {
        types: ['textStyle'],
        attributes: {
          color: {
            default: null,
            parseHTML: (element) =>
              this.options.keepBlack ? readTextColor(element) : parseTextColor(element),
            renderHTML: (attributes) => renderTextColor(attributes.color),
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setTextColor:
        (color) =>
        ({ commands }) => {
          const stored = toStoredColor(color);
          return stored === null ? false : commands.setMark('textStyle', { color: stored });
        },
      unsetTextColor:
        () =>
        ({ chain }) =>
          chain().setMark('textStyle', { color: null }).removeEmptyTextStyle().run(),
    };
  },
});
