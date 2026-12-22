// @vitest-environment jsdom
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap';
import { expect, test } from 'vitest';
import { CONTENT_FIELD, contentSchema } from '../content-extensions';
import { exportFileName, exportHtml } from './export-html';

const text = (value: string, marks?: unknown[]) => ({ type: 'text', text: value, marks });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });

function docOf(...content: unknown[]) {
  return prosemirrorJSONToYDoc(contentSchema, { type: 'doc', content }, CONTENT_FIELD);
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

test('writes a standalone file', () => {
  const html = exportHtml(docOf(para(text('Body'))), 'Plan');
  expect(html.startsWith('<!doctype html>')).toBe(true);
  const page = parse(html);
  expect(page.querySelector('meta[charset="utf-8"]')).not.toBeNull();
  expect(page.querySelector('meta[name="generator"][content="coauthor"]')).not.toBeNull();
  expect(page.title).toBe('Plan');
  const heading = page.querySelector('h1[data-coauthor-title]');
  expect(heading?.getAttribute('dir')).toBe('auto');
  expect(heading?.textContent).toBe('Plan');
  expect(page.querySelector('main')?.textContent).toBe('Body');
  expect(page.querySelector('link, script, img')).toBeNull();
  expect(html).not.toContain('url(');
});

test('puts dir auto on every block', () => {
  const page = parse(
    exportHtml(
      docOf(
        para(text('a')),
        { type: 'heading', attrs: { level: 1 }, content: [text('b')] },
        { type: 'heading', attrs: { level: 3 }, content: [text('c')] },
        { type: 'orderedList', content: [{ type: 'listItem', content: [para(text('d'))] }] },
        {
          type: 'taskList',
          content: [{ type: 'taskItem', attrs: { checked: true }, content: [para(text('e'))] }],
        },
        { type: 'blockquote', content: [para(text('f'))] },
        { type: 'codeBlock', content: [text('g')] },
      ),
      'T',
    ),
  );
  const blocks = page.querySelectorAll(
    'main p, main h1, main h2, main h3, main li, main blockquote, main pre',
  );
  expect(blocks.length).toBe(10);
  for (const block of blocks) expect(block.getAttribute('dir')).toBe('auto');
});

test('writes presets in their light values', () => {
  const page = parse(
    exportHtml(
      docOf(
        para(
          text('red', [{ type: 'textStyle', attrs: { color: 'preset:red' } }]),
          text('yellow', [{ type: 'highlight', attrs: { color: 'preset:yellow' } }]),
          text('custom', [{ type: 'textStyle', attrs: { color: '#123456' } }]),
        ),
      ),
      'T',
    ),
  );
  expect(page.querySelector('span[data-text-color="red"]')?.getAttribute('style')).toMatch(
    /color: #c62828/,
  );
  expect(page.querySelector('mark[data-highlight-color="yellow"]')?.getAttribute('style')).toMatch(
    /background-color: #fff1a8/,
  );
  const custom = [...page.querySelectorAll('span')].find((s) => s.textContent === 'custom');
  // Tiptap writes it through the DOM, which may spell it as rgb(); either is the same color.
  expect(custom?.getAttribute('style')).toMatch(/color: (#123456|rgb\(18, 52, 86\))/);
});

test('escapes markup-like title and text', () => {
  const title = '</title><script>alert(1)</script>';
  const body = '<b>&amp;"x"</b>';
  const page = parse(exportHtml(docOf(para(text(body))), title));
  expect(page.title).toBe(title);
  expect(page.querySelector('[data-coauthor-title]')?.textContent).toBe(title);
  expect(page.querySelector('main p')?.textContent).toBe(body);
  expect(page.querySelectorAll('script').length).toBe(0);
});

test('keeps bidi controls', () => {
  const value = 'a\u202Eb\u2067c\u200F';
  const page = parse(exportHtml(docOf(para(text(value))), 'T'));
  expect(page.querySelector('main p')?.textContent).toBe(value);
});

test('shows spaces and tabs as they were typed', () => {
  const page = parse(exportHtml(docOf(para(text('a  b'))), 'T'));
  document.head.append(document.importNode(page.querySelector('style')!, true));
  document.body.innerHTML = page.body.innerHTML;
  expect(getComputedStyle(document.querySelector('main p')!).whiteSpace).toBe('pre-wrap');
});

test('exportFileName', () => {
  expect(exportFileName('a/b:c*?"<>|d')).toBe('a-b-c------d.html');
  expect(exportFileName('  ')).toBe('Untitled document.html');
  const name = exportFileName('👩‍👩‍👧'.repeat(300));
  const stem = name.slice(0, -'.html'.length);
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(stem)];
  expect(graphemes.length).toBe(100);
  expect(graphemes.every(({ segment }) => segment === '👩‍👩‍👧')).toBe(true);
});
