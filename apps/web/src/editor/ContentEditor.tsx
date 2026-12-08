import { editorExtensions } from '@coauthor/editor';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import type * as Y from 'yjs';
import './ContentEditor.css';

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
}: {
  doc: Y.Doc;
  editable: boolean;
  /** The editor's accessible name: the document's display title. */
  label: string;
  onContentError: () => void;
  onReady?: (editor: Editor) => void;
}) {
  const [locked, setLocked] = useState(false);
  // The latest callback, for the editor's handler, which is created once per doc.
  const onContentErrorRef = useRef(onContentError);
  useEffect(() => {
    onContentErrorRef.current = onContentError;
  }, [onContentError]);

  const editor = useEditor(
    {
      extensions: editorExtensions(doc),
      editable: false,
      enableContentCheck: true,
      onContentError: ({ editor: failed }) => {
        failed.setEditable(false);
        setLocked(true);
        onContentErrorRef.current();
      },
      editorProps: {
        attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label },
      },
    },
    [doc],
  );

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
