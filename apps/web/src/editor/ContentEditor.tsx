import {
  editorExtensions,
  redrawCursors,
  type CursorPerson,
  type PresenceSource,
} from '@coauthor/editor';
import {
  setCommentHighlights,
  trackDraft,
  type Draft,
  type HighlightView,
} from '@coauthor/editor/comments';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type * as Y from 'yjs';
import './ContentEditor.css';
import './PresenceCursors.css';

const unknownPerson = (): CursorPerson => ({ name: 'Unknown user', color: 'gray' });

/** A describe function that always asks the latest people it was given. */
function latestPeople() {
  let current: (userId: string) => CursorPerson = unknownPerson;
  return {
    describe: (userId: string) => current(userId),
    set(next: (userId: string) => CursorPerson) {
      current = next;
    },
  };
}

/**
 * The rich-text editor, bound to a document's content `Y.Doc`. Content the schema can't parse
 * (written by a newer app version) locks it for as long as it is mounted, and the content is
 * kept: it never calls the binding's `disableCollaboration`, which destroys the doc, and never
 * clears anything (docs/adr/0004).
 */
export function ContentEditor({
  doc,
  editable,
  label,
  onContentError,
  onReady,
  presence,
  ownUserId = null,
  describe,
  comments,
  highlights,
  draft = null,
}: {
  doc: Y.Doc;
  editable: boolean;
  /** The editor's accessible name: the document's display title. */
  label: string;
  onContentError: () => void;
  onReady?: (editor: Editor) => void;
  /** Who else is here, and where: other people's carets are drawn from it. */
  presence?: PresenceSource;
  /** This device's user, whose other tabs and devices get no caret here. */
  ownUserId?: string | null;
  /** The person behind a user ID, for caret labels. */
  describe?: (userId: string) => CursorPerson;
  /** The document's comments, whose threads are placed in the text. */
  comments?: Y.Doc;
  /** Which threads' highlights are drawn, and which is selected. */
  highlights?: HighlightView;
  /** The new comment being written, whose text is highlighted too. */
  draft?: Draft | null;
}) {
  const [locked, setLocked] = useState(false);
  // The latest callback: a new one alone is no reason to report again.
  const onContentErrorRef = useRef(onContentError);
  useLayoutEffect(() => {
    onContentErrorRef.current = onContentError;
  }, [onContentError]);
  // The latest people, read by the cursors, which are created once per doc.
  const [people] = useState(latestPeople);
  useEffect(() => {
    people.set(describe ?? unknownPerson);
  }, [people, describe]);

  const editor = useEditor(
    {
      extensions: editorExtensions(
        doc,
        presence === undefined
          ? undefined
          : { source: presence, ownUserId, describe: people.describe },
        comments === undefined ? undefined : { comments },
      ),
      editable: false,
      // Read-only pages take focus too, for reading and selecting from the keyboard (4.10a).
      coreExtensionOptions: { tabindex: { value: '0' } },
      enableContentCheck: true,
      onContentError: ({ editor: failed }) => {
        failed.setEditable(false);
        setLocked(true);
      },
      editorProps: {
        attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label },
      },
    },
    [doc, presence, ownUserId, comments],
  );

  // Not from the handler above: with unreadable content it runs while this renders, when React
  // doesn't allow changing the screen's state. Before the next paint, so that the toolbar never
  // shows on a locked page. Its commands would change nothing there anyway.
  useLayoutEffect(() => {
    if (locked) onContentErrorRef.current();
  }, [locked]);

  // A profile arrived or changed: the carets' names and colors follow.
  useEffect(() => {
    redrawCursors(editor);
  }, [editor, describe]);

  useEffect(() => {
    editor.setEditable(editable && !locked);
  }, [editor, editable, locked]);

  useEffect(() => {
    editor.setOptions({
      editorProps: {
        attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label },
      },
    });
  }, [editor, label]);

  useEffect(() => {
    onReady?.(editor);
  }, [editor, onReady]);

  useEffect(() => {
    if (highlights === undefined || comments === undefined || editor.isDestroyed) return;
    setCommentHighlights(editor.view, highlights);
  }, [editor, comments, highlights]);

  useEffect(() => {
    if (!editor.isDestroyed) trackDraft(editor.view, draft);
  }, [editor, draft]);

  return <EditorContent editor={editor} className="content-editor" />;
}
