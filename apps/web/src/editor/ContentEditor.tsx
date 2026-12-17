import {
  editorExtensions,
  redrawCursors,
  type CursorPerson,
  type PresenceSource,
} from '@coauthor/editor';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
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

/** Whether comment threads may be repaired, asked by the editor before each repair. */
function repairRule() {
  let allowed = false;
  let unreadable = false;
  return {
    may: () => allowed && !unreadable,
    allow(next: boolean) {
      allowed = next;
    },
    /** Positions in content the schema can't parse can't be trusted. */
    stop() {
      unreadable = true;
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
  describe,
  comments,
  mayRepairComments = false,
}: {
  doc: Y.Doc;
  editable: boolean;
  /** The editor's accessible name: the document's display title. */
  label: string;
  onContentError: () => void;
  onReady?: (editor: Editor) => void;
  /** Who else is here, and where: other people's carets are drawn from it. */
  presence?: PresenceSource;
  /** The person behind a user ID, for caret labels. */
  describe?: (userId: string) => CursorPerson;
  /** The document's comments, whose threads are kept on their text. */
  comments?: Y.Doc;
  /** Whether this person may write comments now, so may repair a thread an edit broke. */
  mayRepairComments?: boolean;
}) {
  const [locked, setLocked] = useState(false);
  // The latest callback, for the editor's handler, which is created once per doc.
  const onContentErrorRef = useRef(onContentError);
  useEffect(() => {
    onContentErrorRef.current = onContentError;
  }, [onContentError]);
  // The latest people, read by the cursors, which are created once per doc.
  const [people] = useState(latestPeople);
  useEffect(() => {
    people.set(describe ?? unknownPerson);
  }, [people, describe]);

  const [repairs] = useState(repairRule);
  useEffect(() => {
    repairs.allow(mayRepairComments);
  }, [repairs, mayRepairComments]);

  const editor = useEditor(
    {
      extensions: editorExtensions(
        doc,
        presence === undefined ? undefined : { source: presence, describe: people.describe },
        comments === undefined ? undefined : { comments, mayRepair: repairs.may },
      ),
      editable: false,
      // Read-only pages take focus too, for reading and selecting from the keyboard (4.10a).
      coreExtensionOptions: { tabindex: { value: '0' } },
      enableContentCheck: true,
      onContentError: ({ editor: failed }) => {
        repairs.stop();
        failed.setEditable(false);
        setLocked(true);
        onContentErrorRef.current();
      },
      editorProps: {
        attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label },
      },
    },
    [doc, presence, comments],
  );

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

  return <EditorContent editor={editor} className="content-editor" />;
}
