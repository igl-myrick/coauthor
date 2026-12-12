import { isAllowedLinkUri } from '@coauthor/editor';
import type { Editor } from '@tiptap/react';

/**
 * A scheme the user typed (`https:`, `mailto:`, `javascript:`), which is kept and then checked.
 * A bare host with a port (`example.com:8080/a`, `localhost:3000`) is not one.
 */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i;
const BARE_EMAIL = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;

/**
 * What the user typed into the link field, as an address the schema allows, or null. A bare
 * email becomes `mailto:`, any other address without a scheme `https://` (formatting toolbar
 * design, "Link popover").
 */
export function linkAddress(input: string): string | null {
  const value = input.trim();
  if (value === '') return null;
  let href: string;
  if (HAS_SCHEME.test(value)) href = value;
  else if (BARE_EMAIL.test(value)) href = `mailto:${value}`;
  else href = `https://${value}`;
  return isAllowedLinkUri(href) ? href : null;
}

/**
 * Links `href`: the selection; at an empty cursor inside a link, that whole link; otherwise
 * inserts `text` there, linked. Returns whether the command ran.
 */
export function applyLink(editor: Editor, href: string, text: string): boolean {
  const { empty } = editor.state.selection;
  if (!empty) return editor.chain().focus().setLink({ href }).run();
  if (editor.isActive('link')) {
    return editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
  }
  return editor
    .chain()
    .focus()
    .insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] })
    .run();
}

/** Removes the whole link at the selection. */
export function removeLink(editor: Editor): void {
  editor.chain().focus().extendMarkRange('link').unsetLink().run();
}
