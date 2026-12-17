// Reading with the keyboard (comments design, 4.10a): a read-only page takes focus, and these
// keys move and extend the selection in it, which a browser does only in editable text. They
// move the browser's own selection, so lines and text direction are as rendered, and hand the
// result to the editor, so presence publishes it like any other. Never changes the document.

import { Extension, isMacOS } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { readOnlyCaret } from './read-only-caret';

/** Which side of its position the caret is drawn on: they differ where a line wraps. */
const caretSide = new PluginKey<1 | -1>('readOnlySelection');

type Granularity = 'character' | 'word' | 'line' | 'lineboundary';

type Step = { direction: 'left' | 'right' | 'forward' | 'backward'; by: Granularity };

type Move = { to: 'start' | 'end' | 'all' } | Step;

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

/** The place in the text after (1) or before (-1) a position, or null with none there. */
function textBeside(view: EditorView, pos: number, side: 1 | -1) {
  const next = pos + side;
  if (next < 0 || next > view.state.doc.content.size) return null;
  const { node, offset } = view.domAtPos(next, -side);
  const at = offset - side;
  if (node.nodeType !== Node.TEXT_NODE || at < 0 || at > (node.nodeValue ?? '').length) return null;
  return { node, offset: at };
}

/**
 * Where a step from `from` that came to rest at `landed` should end. Browsers stop at anything
 * between blocks that holds no text, such as a rule, and at someone's caret at a block's end:
 * from there, go on to the nearest text.
 */
function settle(doc: ProseMirrorNode, from: number, landed: number, key: Step): number {
  const $landed = doc.resolve(landed);
  if (landed !== from && $landed.parent.inlineContent) return landed;

  const $from = doc.resolve(from);
  if (!$from.parent.inlineContent) return landed;
  let ahead: boolean;
  if (landed !== from) ahead = landed > from;
  else if (key.by === 'line') ahead = key.direction === 'forward';
  else if (key.by === 'lineboundary') return landed;
  else if ($from.parent.content.size === 0) ahead = key.direction === 'right';
  // Stuck at one end of the block, whichever way its text runs.
  else if ($from.parentOffset === 0) ahead = false;
  else if ($from.parentOffset === $from.parent.content.size) ahead = true;
  else return landed;

  const edge = doc.resolve(ahead ? $from.after() : $from.before());
  return Selection.findFrom(edge, ahead ? 1 : -1, true)?.head ?? from;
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
    // The end of a wrapped line is also the start of the next: End means the first.
    const lineEnd = 'by' in key && key.by === 'lineboundary' && key.direction === 'forward';
    view.dispatch(tr.setMeta(caretSide, lineEnd ? -1 : 1).scrollIntoView());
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

  const step = () => {
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    selection.modify(extend ? 'extend' : 'move', key.direction, key.by);
    // Past the document's start or end it goes on into the rest of the page: put it back.
    if (!inside() && anchorNode !== null && focusNode !== null) {
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
    }
  };
  const headNow = () =>
    selection.focusNode === null
      ? current.head
      : view.posAtDOM(selection.focusNode, selection.focusOffset, 1);

  const head = headNow();
  step();
  // Firefox steps into someone's caret, which is drawn in the text, not past it: start again
  // from the text on either side. Which side is ahead depends on the text's direction.
  if (key.by === 'character' || key.by === 'word') {
    for (const side of [1, -1] as const) {
      if (headNow() !== head) break;
      const beside = textBeside(view, head, side);
      if (beside === null) continue;
      if (extend) selection.extend(beside.node, beside.offset);
      else selection.collapse(beside.node, beside.offset);
      step();
    }
  }
  if (selection.anchorNode !== null) {
    const to = settle(doc, head, headNow(), key);
    commit(extend ? view.posAtDOM(selection.anchorNode, selection.anchorOffset, 1) : to, to);
  }
  return true;
}

/** Keyboard selection in a read-only document. Does nothing while the editor is editable. */
export const ReadOnlySelection = Extension.create({
  name: 'readOnlySelection',

  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin<1 | -1>({
        key: caretSide,
        state: {
          init: () => 1,
          apply: (tr, side) =>
            (tr.getMeta(caretSide) as 1 | -1 | undefined) ?? (tr.selectionSet ? 1 : side),
        },
        view: (view) =>
          readOnlyCaret(view, {
            isEditable: () => editor.isEditable,
            side: () => caretSide.getState(view.state) ?? 1,
          }),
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
