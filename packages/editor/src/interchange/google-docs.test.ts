// @vitest-environment jsdom
import type { JSONContent } from '@tiptap/core';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { describe, expect, test } from 'vitest';
import type * as Y from 'yjs';
import { CONTENT_FIELD } from '../content-extensions';
import FIXTURE from './fixtures/google-docs.html?raw';
import { importHtml } from './import-html';

const jsonOf = (doc: Y.Doc) =>
  yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD)) as JSONContent;

function textOf(node: JSONContent): string {
  return node.text ?? (node.content ?? []).map(textOf).join('');
}

/** Every text node, with the marks on it. */
function texts(node: JSONContent): JSONContent[] {
  return node.type === 'text' ? [node] : (node.content ?? []).flatMap(texts);
}

/**
 * The marks on the first text node that is exactly `value`. A text style with no color is left
 * out: any span with a style parses as one, on paste as here, and it shows nothing.
 */
function marksOn(doc: JSONContent, value: string): string[] {
  const node = texts(doc).find((t) => t.text === value);
  if (node === undefined) throw new Error(`no text "${value}"`);
  const marks = (node.marks ?? []).filter((m) => m.type !== 'textStyle' || m.attrs?.color != null);
  return marks.map((m) => (m.attrs?.color != null ? `${m.type}:${String(m.attrs.color)}` : m.type));
}

/** A list's items as their own text and their nested lists. */
type Item = { text: string; children: Item[] };
function items(list: JSONContent): Item[] {
  return (list.content ?? []).map((item) => ({
    text: textOf(item.content?.[0] ?? {}),
    children: (item.content ?? []).slice(1).flatMap(items),
  }));
}

const page = (style: string, body: string) =>
  `<html><head><style type="text/css">${style}</style></head><body>${body}</body></html>`;

describe('the Google Docs fixture', () => {
  const imported = importHtml(FIXTURE, 'google-docs.html');
  const doc = jsonOf(imported.content);
  const blocks = doc.content ?? [];
  const find = (type: string, text: string) =>
    blocks.find((b) => b.type === type && textOf(b).startsWith(text));

  test('headings and the title style', () => {
    expect(find('heading', 'Header 1')?.attrs?.level).toBe(1);
    expect(find('heading', 'Header 2')?.attrs?.level).toBe(2);
    expect(find('heading', 'Header 3')?.attrs?.level).toBe(3);
    expect(find('paragraph', 'Header 4')).toBeDefined();
    expect(find('paragraph', 'Title')).toBeDefined();
    expect(imported.title).toBe('google-docs');
  });

  test('marks from class rules', () => {
    expect(
      marksOn(
        doc,
        'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.',
      ),
    ).toContain('underline');
    expect(marksOn(doc, '\u00a0enim')).toContain('bold');
    expect(marksOn(doc, 'voluptate velit')).toContain('strike');
    expect(
      marksOn(
        doc,
        'Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.',
      ),
    ).toContain('italic');
    const both = marksOn(
      doc,
      'Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.',
    );
    expect(both).toEqual(expect.arrayContaining(['bold', 'italic']));
  });

  test('colors: custom ones kept, black, heading and link colors not', () => {
    expect(marksOn(doc, 'Lorem')).toContain('textStyle:#a61c00');
    expect(marksOn(doc, 'ipsum ')).toContain('textStyle:#9bb9d8');
    for (const heading of ['Header 1', 'Header 3', 'Header 4', 'Title']) {
      expect(marksOn(doc, heading).filter((m) => m.startsWith('textStyle:'))).toEqual([]);
    }
    expect(marksOn(doc, 'https://www.google.com/')).toEqual(['link']);
  });

  test('the link points at its target, not a Google redirect', () => {
    const link = texts(doc)
      .flatMap((t) => t.marks ?? [])
      .find((m) => m.type === 'link');
    expect(link?.attrs?.href).toBe('https://www.google.com/');
  });

  test('nested lists come back nested', () => {
    const bullets = blocks.find((b) => b.type === 'bulletList' && textOf(b).startsWith('Lorem'));
    expect(items(bullets ?? {})).toEqual([
      { text: 'Lorem ipsum', children: [] },
      {
        text: 'Lorem ipsum dolor sit amet',
        children: [
          {
            text: 'Nested bullet point',
            children: [
              { text: 'Further nested bullet point', children: [] },
              { text: 'Text', children: [] },
            ],
          },
          { text: 'More text', children: [] },
        ],
      },
    ]);
    const numbered = blocks.find((b) => b.type === 'orderedList');
    expect(items(numbered ?? {})).toEqual([
      { text: 'Item one', children: [] },
      {
        text: 'Item two',
        children: [
          { text: 'Item three', children: [] },
          { text: 'Item four', children: [] },
        ],
      },
      { text: 'Item', children: [] },
    ]);
  });

  test('the checklist comes in as bullets, checked items struck through', () => {
    const list = blocks.find((b) => b.type === 'bulletList' && textOf(b).startsWith('Item one'));
    expect(items(list ?? {}).map((i) => i.text)).toEqual([
      'Item one',
      'Item two',
      'Item three',
      'Item four',
      'Item five',
      'Item six',
    ]);
    const struck = texts(list ?? {})
      .filter((t) => t.marks?.some((m) => m.type === 'strike'))
      .map((t) => t.text);
    expect(struck).toEqual(['Item two', 'Item five', 'Item six']);
  });
  test('a highlight and monospace text from class rules', () => {
    expect(marksOn(doc, 'esse cillum dolore eu fugiat nulla')).toEqual(['highlight:#ffff00']);
    expect(marksOn(doc, 'Lorem ipsum dolor sit amet')).toEqual(['code']);
    // The indent Google writes before it as no-break spaces stays, as typed.
    const paragraph = find('paragraph', '\u00a0'.repeat(8) + 'Lorem ipsum dolor sit amet');
    expect(paragraph).toBeDefined();
  });

  test('right-to-left lists keep their Arabic items in place', () => {
    const lists = blocks.filter(
      (b) =>
        (b.type === 'bulletList' || b.type === 'orderedList') && /^Item 1.*البند/.test(textOf(b)),
    );
    expect(lists.map((list) => list.type)).toEqual(['bulletList', 'bulletList', 'orderedList']);
    for (const list of lists) {
      expect(items(list)).toEqual([
        { text: 'Item 1', children: [] },
        { text: 'البند الثاني', children: [] },
        { text: 'Item 3', children: [] },
      ]);
    }
  });

  test('rule, right-to-left text, and what was dropped', () => {
    expect(blocks.some((b) => b.type === 'horizontalRule')).toBe(true);
    const source = new DOMParser().parseFromString(FIXTURE, 'text/html');
    const rtl = [...source.querySelectorAll('p')]
      .map((p) => p.textContent)
      .filter((t) => /[\u0590-\u06ff]/.test(t));
    expect(rtl.length).toBeGreaterThanOrEqual(3);
    const all = blocks.map(textOf);
    for (const paragraph of rtl) expect(all).toContain(paragraph);
    expect(all.some((t) => t.startsWith('iPhone '))).toBe(true);
    const mixed = blocks.find((b) => b.type === 'bulletList' && textOf(b).startsWith('Item 1'));
    expect(items(mixed ?? {}).length).toBe(3);
    expect(imported.dropped).toEqual(['image', 'table', 'checklist', 'comment']);
    expect(all.join(' ')).toContain('Label 1');
  });

  test('comments stay out: neither their markers nor what they say', () => {
    expect(blocks.map(textOf)).toContain('Text with a comment!');
    expect(textOf(doc)).not.toContain('test comment');
    expect(textOf(doc)).not.toContain('[a]');
  });

  test('a footnote keeps its number and its text, as plain text', () => {
    expect(blocks.map(textOf)).toContain('Text with a footnote![1]');
    expect(blocks.map(textOf)).toContain('[1]\u00a0Test footnote');
    const links = texts(doc)
      .flatMap((t) => t.marks ?? [])
      .filter((m) => m.type === 'link')
      .map((m) => String(m.attrs?.href));
    expect(links.filter((href) => href.startsWith('#'))).toEqual([]);
  });

  test('a page break leaves no line and no empty paragraph', () => {
    const at = blocks.findIndex((b) => textOf(b) === 'Before the break');
    expect(at).toBeGreaterThan(-1);
    expect(textOf(blocks[at + 1] ?? {})).toBe('After the break');
  });

  test('bold on one word of a link, and on a whole list item', () => {
    expect(marksOn(doc, 'Read the ')).toEqual(['link']);
    expect(marksOn(doc, 'guide').sort()).toEqual(['bold', 'link']);
    expect(marksOn(doc, 'LIST ITEM FOUR')).toEqual(['bold']);
    expect(marksOn(doc, 'List Item Five')).toEqual([]);
  });
});

describe('the Google pass, by hand', () => {
  test('unwraps google redirects', () => {
    const imported = importHtml(
      page(
        '',
        '<p><a href="https://www.google.com/url?q=https%3A%2F%2Fex.com%2Fa%3Fb%3D1&amp;sa=D">l</a></p>',
      ),
      'f.html',
    );
    const link = texts(jsonOf(imported.content))[0]?.marks?.find((m) => m.type === 'link');
    expect(link?.attrs?.href).toBe('https://ex.com/a?b=1');
  });
  test('reads only rules for one class, as Google writes them', () => {
    const doc = jsonOf(
      importHtml(
        page(
          '/* .gone{font-weight:700} */ .a .b{color:#ff0000} p.c{font-weight:700} ' +
            '@media print{.d{font-style:italic}} .e, .f{text-decoration:line-through}',
          '<p><span class="b">descendant</span></p><p class="c">compound</p>' +
            '<p><span class="d">media</span></p><p><span class="gone">comment</span></p>' +
            '<p><span class="f">listed</span></p>',
        ),
        'f.html',
      ).content,
    );
    expect(marksOn(doc, 'descendant')).toEqual([]);
    expect(marksOn(doc, 'compound')).toEqual([]);
    expect(marksOn(doc, 'media')).toEqual([]);
    expect(marksOn(doc, 'comment')).toEqual([]);
    expect(marksOn(doc, 'listed')).toEqual(['strike']);
  });

  test('a later rule wins over an earlier one, whatever the class order', () => {
    const doc = jsonOf(
      importHtml(
        page(
          '.p{color:#111111} .q{color:#222222} .p{font-style:italic}',
          '<p><span class="q p">both</span></p>',
        ),
        'f.html',
      ).content,
    );
    expect(marksOn(doc, 'both').sort()).toEqual(['italic', 'textStyle:#222222']);
  });

  test("doesn't override inline styles", () => {
    const doc = jsonOf(
      importHtml(
        page('.c1{font-weight:700}', '<p><span class="c1" style="font-weight:400">x</span></p>'),
        'f.html',
      ).content,
    );
    expect(marksOn(doc, 'x')).toEqual([]);
  });

  test("a bold or italic item doesn't make its plain text bold or italic", () => {
    const doc = jsonOf(
      importHtml(
        page(
          '.b{font-weight:700} .i{font-style:italic} .plain{font-weight:400;font-style:normal}',
          '<ul class="lst-kix_a-0"><li class="b i"><span class="plain">plain</span>' +
            '<span class="b">bold</span></li></ul>',
        ),
        'f.html',
      ).content,
    );
    expect(marksOn(doc, 'plain')).toEqual([]);
    expect(marksOn(doc, 'bold')).toContain('bold');
  });

  test('every paragraph of every comment goes, and nothing around them', () => {
    const imported = importHtml(
      page(
        '',
        '<div><p>One<sup><a href="#cmnt1" id="cmnt_ref1">[a]</a></sup>' +
          '<sup><a href="#cmnt2" id="cmnt_ref2">[b]</a></sup> two</p>' +
          '<div><p><a href="#cmnt_ref1" id="cmnt1">[a]</a><span>first</span></p><p>more</p></div>' +
          '<div><p><a href="#cmnt_ref2" id="cmnt2">[b]</a><span>second</span></p></div></div>',
      ),
      'f.html',
    );
    expect(jsonOf(imported.content).content?.map(textOf)).toEqual(['One two']);
    expect(imported.dropped).toEqual(['comment']);
  });

  test('a comment outside a box of its own takes only its paragraph', () => {
    const imported = importHtml(
      page('', '<div><p>Kept</p><p><a href="#cmnt_ref1" id="cmnt1">[a]</a>said</p></div>'),
      'f.html',
    );
    expect(jsonOf(imported.content).content?.map(textOf)).toEqual(['Kept']);
  });

  test("another page's own lines and links to its parts stay", () => {
    const doc = jsonOf(
      importHtml(
        page('', '<p>a</p><hr><p></p><p><a href="#part" id="comments">b</a></p>'),
        'f.html',
      ).content,
    );
    expect(doc.content?.map((b) => b.type)).toEqual([
      'paragraph',
      'horizontalRule',
      'paragraph',
      'paragraph',
    ]);
    expect(marksOn(doc, 'b')).toEqual(['link']);
  });

  test('rebuilds list levels', () => {
    const doc = jsonOf(
      importHtml(
        page(
          '',
          '<ul class="lst-kix_a-0"><li>one</li></ul><ul class="lst-kix_a-1"><li>two</li></ul>' +
            '<ul class="lst-kix_a-0"><li>three</li></ul>',
        ),
        'f.html',
      ).content,
    );
    expect(doc.content?.length).toBe(1);
    expect(items(doc.content?.[0] ?? {})).toEqual([
      { text: 'one', children: [{ text: 'two', children: [] }] },
      { text: 'three', children: [] },
    ]);
  });
  test('a numbered list split by a paragraph keeps counting', () => {
    const doc = jsonOf(
      importHtml(
        page(
          '',
          '<ol class="lst-kix_n-0 start" start="1"><li>one</li><li>two</li></ol><p>Between</p>' +
            '<ol class="lst-kix_n-0" start="3"><li>three</li></ol>',
        ),
        'f.html',
      ).content,
    );
    expect(
      doc.content?.map((node): [string | undefined, unknown] => [
        node.type,
        node.attrs?.['start'] ?? null,
      ]),
    ).toEqual([
      ['orderedList', 1],
      ['paragraph', null],
      ['orderedList', 3],
    ]);
  });

  test('monospace text becomes inline code', () => {
    const doc = jsonOf(
      importHtml(
        page(
          '.c1{font-family:"Courier New";font-weight:400}.c2{font-family:"Roboto Mono"}',
          '<p><span class="c1">a()</span> <span class="c2">b()</span> <span>c</span></p>',
        ),
        'f.html',
      ).content,
    );
    expect(marksOn(doc, 'a()')).toEqual(['code']);
    expect(marksOn(doc, 'b()')).toEqual(['code']);
    expect(marksOn(doc, ' c')).toEqual([]);
  });

  test('highlights from class rules', () => {
    const doc = jsonOf(
      importHtml(
        page('.c1{background-color:#ffff00}', '<p><span class="c1">hi</span></p>'),
        'f.html',
      ).content,
    );
    expect(marksOn(doc, 'hi')).toEqual(['highlight:#ffff00']);
  });

  test('an unchecked-only list is plain bullets', () => {
    const imported = importHtml(
      page('', '<ul class="lst-kix_b-0"><li>a</li><li>b</li></ul>'),
      'f.html',
    );
    expect(imported.dropped).toEqual([]);
  });
});
