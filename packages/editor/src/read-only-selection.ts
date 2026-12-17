// Reading with the keyboard (comments design, 4.10a): a read-only page takes focus, and these
// keys move and extend the selection in it, which a browser does only in editable text. They
// move the browser's own selection, so lines and text direction are as rendered, and hand the
// result to the editor, so presence publishes it like any other. Never changes the document.

import { Extension, isMacOS } from '@tiptap/core';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { readOnlyCaret } from './read-only-caret';

type Granularity = 'character' | 'word' | 'line' | 'lineboundary';

type Move =
  | { to: 'start' | 'end' | 'all' }
  | { direction: 'left' | 'right' | 'forward' | 'backward'; by: Granularity };

/** What a key does, or null for one the browser keeps. Shift is for the caller. */
function moveFor(event: KeyboardEvent): Move | null {
  const mac = isMacOS();
  const held = [event.ctrlKey, event.altKey, event.metaKey].filter(Boolean).length;
  const command = held === 1 && (mac ? event.metaKey : event.ctrlKey);
  // Option on a Mac only: elsewhere Alt with an arrow goes back and forward in the browser.
  const word = held === 1 && (mac ? event.altKey : event.ctrlKey);
  if (held > 0 && !command && !word) return null;

  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowRight': {
      const right = event.key === 'ArrowRight';
      if (mac && command) return { direction: right ? 'forward' : 'backward', by: 'lineboundary' };
      return { direction: right ? 'right' : 'left', by: word ? 'word' : 'character' };
    }
    case 'ArrowUp':
    case 'ArrowDown': {
      const down = event.key === 'ArrowDown';
      if (mac && command) return { to: down ? 'end' : 'start' };
      return held > 0 ? null : { direction: down ? 'forward' : 'backward', by: 'line' };
    }
    case 'Home':
    case 'End': {
      const end = event.key === 'End';
      if (command) return { to: end ? 'end' : 'start' };
      return held > 0 ? null : { direction: end ? 'forward' : 'backward', by: 'lineboundary' };
    }
    default:
      return command && !event.shiftKey && event.key.toLowerCase() === 'a' ? { to: 'all' } : null;
  }
}

/** Moves the selection and scrolls it into view; false when this browser can't. */
function move(view: EditorView, { key, extend }: { key: Move; extend: boolean }): boolean {
  const { doc, selection: current } = view.state;
  // Straight to the editor rather than through the browser's `selectionchange`, which comes
  // later, and which ProseMirror ignores at the document's start just after focus.
  const commit = (anchor: number, head: number) => {
    const next = TextSelection.between(doc.resolve(anchor), doc.resolve(head));
    const tr = view.state.tr;
    if (!next.eq(current)) tr.setSelection(next);
    view.dispatch(tr.scrollIntoView());
  };

  const selection = view.dom.ownerDocument.getSelection();
  // Not in every browser (nor in jsdom).
  if (selection === null || typeof selection.modify !== 'function') return false;
  const inside = () =>
    view.dom.contains(selection.anchorNode) && view.dom.contains(selection.focusNode);

  // Elsewhere on the page since: carry on from where the document's was.
  if (!inside()) {
    const from = view.domAtPos(current.anchor);
    const to = view.domAtPos(current.head);
    selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  }

  if ('to' in key) {
    const start = Selection.atStart(doc).from;
    const end = Selection.atEnd(doc).to;
    if (key.to === 'all') commit(start, end);
    else {
      const head = key.to === 'start' ? start : end;
      commit(extend ? current.anchor : head, head);
    }
    return true;
  }

  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  selection.modify(extend ? 'extend' : 'move', key.direction, key.by);
  // Past the document's start or end it goes on into the rest of the page: put it back.
  if (!inside() && anchorNode !== null && focusNode !== null) {
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
  if (selection.anchorNode !== null && selection.focusNode !== null) {
    commit(
      view.posAtDOM(selection.anchorNode, selection.anchorOffset, 1),
      view.posAtDOM(selection.focusNode, selection.focusOffset, 1),
    );
  }
  return true;
}

/** Keyboard selection in a read-only document. Does nothing while the editor is editable. */
export const ReadOnlySelection = Extension.create({
  name: 'readOnlySelection',

  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        key: new PluginKey('readOnlySelection'),
        view: (view) => readOnlyCaret(view, () => editor.isEditable),
        props: {
          attributes: (): Record<string, string> =>
            editor.isEditable ? {} : { 'aria-readonly': 'true' },
          handleDOMEvents: {
            // ProseMirror's own key handling, `handleKeyDown` too, is off in a read-only view.
            keydown(view, event) {
              // Focus on a link or a checkbox in the text is not focus on the page.
              if (editor.isEditable || !view.hasFocus()) return false;
              const key = moveFor(event);
              if (key === null || !move(view, { key, extend: event.shiftKey })) return false;
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});
