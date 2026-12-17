// The reader's own caret in a read-only page (comments design, 4.10a): browsers draw one only
// in editable text. It lies over the page rather than in the text, because anything placed in
// the text at the selection stops Firefox from moving by word there.

import { Selection, type PluginView } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/** Draws the reader's caret over a read-only page: a browser draws none there. */
export function readOnlyCaret(
  view: EditorView,
  { isEditable, side }: { isEditable: () => boolean; side: () => 1 | -1 },
): PluginView {
  const page = view.dom;
  const caret = page.ownerDocument.createElement('span');
  caret.className = 'read-only-caret';
  caret.setAttribute('aria-hidden', 'true');

  const draw = () => {
    // Out and back in, so the blink starts again and a moved caret is always visible.
    caret.remove();
    const { selection } = view.state;
    const parent = page.parentElement;
    if (isEditable() || !view.hasFocus() || !selection.empty || parent === null) return;
    // A newly opened document's selection can be between blocks, at the top of a list.
    const $head = selection.$head.parent.inlineContent
      ? selection.$head
      : Selection.findFrom(selection.$head, 1, true)?.$head;
    if ($head === undefined) return;
    let at: ReturnType<EditorView['coordsAtPos']>;
    try {
      at = view.coordsAtPos($head.pos, side());
    } catch {
      return; // Not laid out, so there is nowhere to draw it.
    }
    const origin = parent.getBoundingClientRect();
    caret.style.left = `${at.left - origin.left}px`;
    caret.style.top = `${at.top - origin.top}px`;
    caret.style.height = `${at.bottom - at.top}px`;
    parent.append(caret);
  };

  page.addEventListener('focus', draw);
  page.addEventListener('blur', draw);
  // A code block scrolls sideways under it; scroll events don't bubble.
  page.addEventListener('scroll', draw, true);
  // The window, or an image or font that arrives late.
  const resized = new ResizeObserver(draw);
  resized.observe(page);

  return {
    update: draw,
    destroy() {
      page.removeEventListener('focus', draw);
      page.removeEventListener('blur', draw);
      page.removeEventListener('scroll', draw, true);
      resized.disconnect();
      caret.remove();
    },
  };
}
