// Pins how the Yjs binding treats content an outdated client's schema doesn't know. This is the
// behavior docs/adr/0004 is built on: if a Tiptap or y-tiptap upgrade makes either test fail,
// revisit the ADR (the version bump rule may be relaxable, or the failure mode may have changed).
import { Schema, type MarkSpec, type NodeSpec } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { initProseMirrorDoc, prosemirrorJSONToYDoc, updateYFragment } from '@tiptap/y-tiptap';
import { expect, it } from 'vitest';
import type * as Y from 'yjs';
import { CONTENT_FIELD, contentSchema as outdatedSchema } from './content-extensions';

const withAttribute = <T extends NodeSpec | MarkSpec>(spec: T | undefined, name: string): T => {
  if (spec === undefined) throw new Error('missing spec');
  return { ...spec, attrs: { ...spec.attrs, [name]: { default: null } } };
};

/** A later schema: one new node attribute, one new mark attribute, one new node type. */
const nodes = outdatedSchema.spec.nodes;
const newerSchema = new Schema({
  nodes: nodes
    .update('heading', withAttribute(nodes.get('heading'), 'anchor'))
    .addToEnd('callout', { group: 'block', content: 'paragraph+' }),
  marks: outdatedSchema.spec.marks.update(
    'textStyle',
    withAttribute(outdatedSchema.spec.marks.get('textStyle'), 'fontSize'),
  ),
});

const text = (value: string, marks?: unknown[]) => ({ type: 'text', text: value, marks });
const paragraph = (value: string) => ({ type: 'paragraph', content: [text(value)] });
const NEWER_DOC = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1, anchor: 'intro' }, content: [text('Heading')] },
    paragraph('unrelated'),
    { type: 'callout', content: [paragraph('a callout')] },
    {
      type: 'paragraph',
      content: [text('big', [{ type: 'textStyle', attrs: { color: null, fontSize: '20px' } }])],
    },
  ],
};

/**
 * An outdated client opens the document and types one character into the first text containing
 * `needle`, going through the same steps as the editor binding: initProseMirrorDoc, a
 * transaction, then updateYFragment. Returns the shared document afterwards.
 */
function outdatedClientTypesIn(needle: string): string {
  const ydoc: Y.Doc = prosemirrorJSONToYDoc(newerSchema, NEWER_DOC, CONTENT_FIELD);
  const fragment = ydoc.getXmlFragment(CONTENT_FIELD);
  const { doc, meta } = initProseMirrorDoc(fragment, outdatedSchema);
  let at = -1;
  doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text?.includes(needle) === true) at = pos + 1;
  });
  const state = EditorState.create({ doc });
  const edited = state.apply(state.tr.insertText('!', at)).doc;
  ydoc.transact(() => updateYFragment(ydoc, fragment, edited, meta));
  return fragment.toJSON();
}

it('deletes an unknown node type for everyone, even when the edit is elsewhere', () => {
  const shared = outdatedClientTypesIn('unrelated');
  expect(shared).not.toContain('<callout>');
  // Attributes outside the edited node survive.
  expect(shared).toContain('anchor="intro"');
  expect(shared).toContain('20px');
});

it('strips unknown attributes from the node or text run it edits', () => {
  expect(outdatedClientTypesIn('Heading')).not.toContain('anchor="intro"');
  expect(outdatedClientTypesIn('big')).not.toContain('20px');
});
