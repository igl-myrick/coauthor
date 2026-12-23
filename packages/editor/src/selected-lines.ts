import { commands, Extension, type Command } from '@tiptap/core';
import { Selection, TextSelection, type EditorState } from '@tiptap/pm/state';

/**
 * The selection without a line it only touches: one it ends at the very start of, or starts at
 * the very end of. Nothing in that line looks selected. An empty line at the start stays: all of
 * it is in the selection.
 */
function selectedLines(selection: Selection): Selection {
  if (!(selection instanceof TextSelection) || selection.$from.sameParent(selection.$to)) {
    return selection;
  }
  const { $from, $to } = selection;
  const { doc } = selection.$from;
  const startsAtEnd = $from.parentOffset > 0 && $from.parentOffset === $from.parent.content.size;
  const from = startsAtEnd
    ? (Selection.findFrom(doc.resolve($from.after()), 1, true)?.from ?? $from.pos)
    : $from.pos;
  const to =
    $to.parentOffset === 0
      ? (Selection.findFrom(doc.resolve($to.before()), -1, true)?.to ?? $to.pos)
      : $to.pos;
  // Only a line break is selected: both lines are touched and neither has anything selected.
  if (from > to || (from === $from.pos && to === $to.pos)) return selection;
  return selection.anchor <= selection.head
    ? TextSelection.create(doc, from, to)
    : TextSelection.create(doc, to, from);
}

/**
 * The state as the commands below see it, to read whether a block format is on: a tool shows
 * what it would change. For reading only; the editor's own selection is untouched.
 */
export function withSelectedLines(state: EditorState): EditorState {
  const selection = selectedLines(state.selection);
  if (selection === state.selection) return state;
  return Object.create(state, { selection: { value: selection } }) as EditorState;
}

/** The command, acting only on lines with something selected. */
function acrossSelectedLines<Args extends unknown[]>(
  command: (...args: Args) => Command,
): (...args: Args) => Command {
  return (...args) =>
    (props) => {
      const selection = selectedLines(props.tr.selection);
      if (selection !== props.tr.selection) props.tr.setSelection(selection);
      // A command's `state` keeps the selection it had until its `tr` is read again.
      void props.state.tr;
      return command(...args)(props);
    };
}

/**
 * The commands that change whole lines (lists, paragraph styles, blockquotes, code blocks,
 * indenting), acting only on lines with something selected. Here rather than in the toolbar, so
 * keyboard shortcuts do the same.
 */
export const SelectedLines = Extension.create({
  name: 'selectedLines',
  addCommands() {
    return {
      toggleList: acrossSelectedLines(commands.toggleList),
      setNode: acrossSelectedLines(commands.setNode),
      toggleNode: acrossSelectedLines(commands.toggleNode),
      toggleWrap: acrossSelectedLines(commands.toggleWrap),
      sinkListItem: acrossSelectedLines(commands.sinkListItem),
      liftListItem: acrossSelectedLines(commands.liftListItem),
    };
  },
});
