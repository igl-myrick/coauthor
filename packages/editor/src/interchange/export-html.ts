import { generateHTML } from '@tiptap/core';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import type * as Y from 'yjs';
import { PRESET_COLORS, PRESET_LIGHT_HEX, type PresetColor } from '../colors';
import { CONTENT_FIELD, contentExtensions } from '../content-extensions';

/** Marks a file as coauthor's own export, so import reads it back without the Google pass. */
export const COAUTHOR_GENERATOR = 'coauthor';

/** The title heading's marker: import takes it as the title and leaves it out of the content. */
export const TITLE_ATTRIBUTE = 'data-coauthor-title';

/** The HTML tags of the blocks that take their direction from their text (`BlockDirection`). */
const BLOCK_TAGS = 'p, h1, h2, h3, li, blockquote, pre';

const UNTITLED = 'Untitled document';
const FILE_NAME_GRAPHEMES = 100;

// Read on its own, the file is a light page; logical properties only, nothing fetched.
const STYLESHEET = `
body { max-width: 46rem; margin-block: 2rem; margin-inline: auto; padding-inline: 1.5rem; color: #1f2328; background: #ffffff; font-family: system-ui, sans-serif; line-height: 1.6; }
p, h1, h2, h3, li, blockquote, pre { unicode-bidi: plaintext; text-align: start; }
p, h1, h2, h3 { white-space: pre-wrap; }
blockquote { border-inline-start: 3px solid #d0d7de; padding-inline-start: 1em; margin-inline: 0; color: #57606a; }
pre, code { font-family: ui-monospace, monospace; background: #f6f8fa; }
pre { padding-block: 0.75em; padding-inline: 1em; overflow-x: auto; }
ul[data-type="taskList"] { list-style: none; padding-inline-start: 0; }
ul[data-type="taskList"] li { display: flex; gap: 0.5em; align-items: flex-start; }
mark { color: inherit; }
`;

function isPreset(name: string | null): name is PresetColor {
  return name !== null && (PRESET_COLORS as readonly string[]).includes(name);
}

/** Appends a declaration as written, so a hex value stays `#rrggbb` (CSSOM would rewrite it as `rgb()`). */
function addStyle(element: Element, declaration: string): void {
  const current = (element.getAttribute('style') ?? '').trim();
  const separator = current === '' || current.endsWith(';') ? '' : ';';
  element.setAttribute('style', `${current}${separator} ${declaration}`.trim());
}

/** Preset colors gain their light value inline; the data attribute stays, for our own import. */
function inlinePresetColors(root: Element): void {
  for (const span of root.querySelectorAll('[data-text-color]')) {
    const name = span.getAttribute('data-text-color');
    if (isPreset(name)) addStyle(span, `color: ${PRESET_LIGHT_HEX.text[name]};`);
  }
  for (const mark of root.querySelectorAll('[data-highlight-color]')) {
    const name = mark.getAttribute('data-highlight-color');
    if (isPreset(name)) addStyle(mark, `background-color: ${PRESET_LIGHT_HEX.highlight[name]};`);
  }
}

/**
 * A document as one standalone HTML file (import/export design, "Export as HTML"). `title` is
 * the title as shown ("Untitled document" for an untitled one). Built on an inert parsed
 * document, so the title and text are escaped by the serializer.
 */
export function exportHtml(doc: Y.Doc, title: string): string {
  const json = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD));
  const content = generateHTML(json, contentExtensions);
  const page = new DOMParser().parseFromString(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="generator" content="${COAUTHOR_GENERATOR}"><title></title><style></style></head><body><h1 ${TITLE_ATTRIBUTE} dir="auto"></h1><main></main></body></html>`,
    'text/html',
  );
  page.title = title;
  const style = page.querySelector('style');
  const heading = page.querySelector(`[${TITLE_ATTRIBUTE}]`);
  const main = page.querySelector('main');
  if (style === null || heading === null || main === null) throw new Error('export skeleton');
  style.textContent = STYLESHEET;
  heading.textContent = title;
  const body = new DOMParser().parseFromString(content, 'text/html').body;
  main.append(...[...body.childNodes].map((node) => page.importNode(node, true)));
  for (const block of main.querySelectorAll(BLOCK_TAGS)) block.setAttribute('dir', 'auto');
  inlinePresetColors(main);
  return `<!doctype html>\n${page.documentElement.outerHTML}`;
}

/** A file name for the export: characters no file system allows become `-`, cut on whole characters. */
export function exportFileName(title: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are invalid in file names
  const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-').trim();
  const stem = cleaned === '' ? UNTITLED : cleaned;
  const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(stem);
  const kept = [...segments].slice(0, FILE_NAME_GRAPHEMES).map(({ segment }) => segment);
  return `${kept.join('').trim()}.html`;
}
