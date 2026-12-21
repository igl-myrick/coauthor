import { prosemirrorJSONToYDoc, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { CONTENT_FIELD, contentSchema } from './content-extensions';
import { rebuildContent } from './rebuild-content';
import { EVERY_FEATURE_DOC } from './test-fixtures';
import { TEXT_MOVES_FIELD } from './text-moves';

const pm = (doc: Y.Doc) => yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD));
const bytesOf = (doc: Y.Doc) => new TextDecoder().decode(Y.encodeStateAsUpdate(doc));

test('rebuildContent keeps every feature', () => {
  const source = prosemirrorJSONToYDoc(contentSchema, EVERY_FEATURE_DOC, CONTENT_FIELD);
  const copy = rebuildContent(source);
  expect(pm(copy)).toEqual(pm(source));
  // Against the fixture itself too, so a loss in the conversion both sides share still shows.
  // Compared as schema nodes, which fill in default attributes the same way on both.
  const fixture = contentSchema.nodeFromJSON(EVERY_FEATURE_DOC);
  expect(contentSchema.nodeFromJSON(pm(copy)).eq(fixture)).toBe(true);
});

test('rebuildContent leaves history behind', () => {
  // Undo keeps deleted items from being collected; no collection at all is the worst case.
  const source = new Y.Doc({ gc: false });
  Y.applyUpdate(
    source,
    Y.encodeStateAsUpdate(
      prosemirrorJSONToYDoc(
        contentSchema,
        {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'keep secret' }] }],
        },
        CONTENT_FIELD,
      ),
    ),
  );
  const paragraph = source.getXmlFragment(CONTENT_FIELD).get(0) as Y.XmlElement;
  (paragraph.get(0) as Y.XmlText).delete(4, 7);
  source.getMap(TEXT_MOVES_FIELD).set('session', 'moves');
  expect(bytesOf(source)).toContain('secret');

  const copy = rebuildContent(source);
  expect(pm(copy)).toEqual(pm(source));
  expect(bytesOf(copy)).not.toContain('secret');
  expect([...copy.share.keys()]).toEqual([CONTENT_FIELD]);
});
