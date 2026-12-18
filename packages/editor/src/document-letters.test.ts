import { prosemirrorJSONToYXmlFragment } from '@tiptap/y-tiptap';
import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { CONTENT_FIELD, contentSchema } from './content-extensions';
import { readLetters } from './document-letters';

const paragraphs = (count: number, first: string) => ({
  type: 'doc',
  content: Array.from({ length: count }, (_, index) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: index === 0 ? first : 'a' }],
  })),
});

// Spreading so many kept blocks into `push` overflows the stack.
it('keeps 200,000 unchanged blocks after an edit to the first', () => {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(CONTENT_FIELD);
  prosemirrorJSONToYXmlFragment(contentSchema, paragraphs(200_000, 'a'), fragment);
  const before = contentSchema.nodeFromJSON(paragraphs(200_000, 'a'));
  const previous = readLetters(before, fragment);
  // The first block's node changes; the rest are the same nodes.
  const edited = before.replace(1, 2, contentSchema.nodeFromJSON(paragraphs(1, 'a')).slice(1, 2));
  expect(readLetters(edited, fragment, previous).blocks).toHaveLength(200_000);
}, 60_000);
