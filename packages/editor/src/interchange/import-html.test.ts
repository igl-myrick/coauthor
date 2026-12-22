// @vitest-environment jsdom
import type { JSONContent } from '@tiptap/core';
import { prosemirrorJSONToYDoc, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { afterEach, expect, test, vi } from 'vitest';
import type * as Y from 'yjs';
import { CONTENT_FIELD, contentSchema } from '../content-extensions';
import { EVERY_FEATURE_DOC } from '../test-fixtures';
import { exportHtml } from './export-html';
import { importHtml } from './import-html';

const text = (value: string): JSONContent => ({ type: 'text', text: value });
const para = (value: string): JSONContent => ({ type: 'paragraph', content: [text(value)] });
const docOf = (doc: JSONContent) => prosemirrorJSONToYDoc(contentSchema, doc, CONTENT_FIELD);
const jsonOf = (doc: Y.Doc) =>
  yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD)) as JSONContent;
const page = (body: string, head = '') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

afterEach(() => {
  vi.restoreAllMocks();
});

test('round-trips every feature', () => {
  const source = docOf(EVERY_FEATURE_DOC);
  const imported = importHtml(exportHtml(source, 'Plan'), 'x.html');
  expect(jsonOf(imported.content)).toEqual(jsonOf(source));
  expect(imported.title).toBe('Plan');
  expect(imported.dropped).toEqual([]);
});

test('round-trips markup-like text', () => {
  const value = '</title><script>x</script> &amp; "q"';
  const source = docOf({ type: 'doc', content: [para(value)] });
  const imported = importHtml(exportHtml(source, value), 'x.html');
  expect(imported.title).toBe(value);
  expect(jsonOf(imported.content)).toEqual(jsonOf(source));
});

test('round-trips direction', () => {
  const source = docOf({
    type: 'doc',
    content: [
      para('مرحبا بالعالم'),
      para('שלום עולם'),
      para('iPhone هو هاتف'),
      para('a\u202Eb\u2067c\u2069\u200F'),
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [para('عنصر')] },
          { type: 'listItem', content: [para('item')] },
        ],
      },
    ],
  });
  expect(jsonOf(importHtml(exportHtml(source, 'T'), 'x.html').content)).toEqual(jsonOf(source));
});

test('round-trips a full emoji title', () => {
  const title = '👩‍👩‍👧'.repeat(100);
  const source = docOf({ type: 'doc', content: [para('x')] });
  expect(importHtml(exportHtml(source, title), 'x.html').title).toBe(title);
});

test('the title heading is the title, not content', () => {
  const imported = importHtml(
    page('<h1 data-coauthor-title>Mine</h1><p>Body</p>', '<title>Other</title>'),
    'f.html',
  );
  expect(imported.title).toBe('Mine');
  expect(JSON.stringify(jsonOf(imported.content))).not.toContain('Mine');
});

test('the title falls back to <title>, then the file name', () => {
  expect(importHtml(page('<p>x</p>', '<title>  Two\n  words </title>'), 'f.html').title).toBe(
    'Two words',
  );
  expect(importHtml(page('<p>x</p>'), 'Notes.final.html').title).toBe('Notes.final');
  expect(importHtml(page('<p>x</p>'), '.html').title).toBe('');
  const long = 'a'.repeat(600);
  expect(importHtml(page('<p>x</p>', `<title>${long}</title>`), 'f.html').title).toBe(
    'a'.repeat(500),
  );
});

test('drops direction', () => {
  const imported = importHtml(
    page('<p dir="rtl" style="direction:rtl;text-align:right">مرحبا</p>'),
    'f.html',
  );
  expect(jsonOf(imported.content)).toEqual({ type: 'doc', content: [para('مرحبا')] });
});

test('reports images and tables', () => {
  const imported = importHtml(
    page('<p>a</p><img src="x.png"><table><tr><td>cell</td></tr></table>'),
    'f.html',
  );
  expect(imported.dropped).toEqual(['image', 'table']);
  const json = JSON.stringify(jsonOf(imported.content));
  expect(json).not.toContain('image');
  expect(json).toContain('cell');
});

test('stays inert', () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(''));
  const imported = importHtml(
    page(
      '<script>window.hit=1</script><img src=x onerror="window.hit=1">' +
        '<iframe src="https://e.x"></iframe><a href="javascript:alert(1)">l</a>' +
        '<style>p{background:url(https://e.x/a)}</style><p>ok</p>',
    ),
    'f.html',
  );
  expect((window as unknown as { hit?: number }).hit).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(JSON.stringify(jsonOf(imported.content))).not.toContain('javascript:');
});

test('applies the paste color rules', () => {
  const imported = importHtml(
    page('<p><span style="color:#000000">a</span><span style="color:rgb(255,0,0)">b</span></p>'),
    'f.html',
  );
  const [a, b] = jsonOf(imported.content).content?.[0]?.content ?? [];
  // Pasted black leaves an empty text style, as on paste: no color either way.
  expect(a?.marks?.find((mark) => mark.attrs?.color != null)).toBeUndefined();
  expect(b?.marks).toEqual([{ type: 'textStyle', attrs: { color: '#ff0000' } }]);
});
