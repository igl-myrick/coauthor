import { limitTitle } from '@coauthor/shared';
import { getSchema } from '@tiptap/core';
import { DOMParser as ContentParser } from '@tiptap/pm/model';
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap';
import type * as Y from 'yjs';
import { CONTENT_FIELD, contentExtensions, contentSchema } from '../content-extensions';
import { TextColor } from '../text-color';
import { COAUTHOR_GENERATOR, TITLE_ATTRIBUTE } from './export-html';
import { cleanGoogleDocs } from './google-docs';

/** Content an import leaves out, named in the new document's banner, in this order. */
export type DroppedKind = 'image' | 'table' | 'checklist' | 'comment';

const DROPPED_ORDER: readonly DroppedKind[] = ['image', 'table', 'checklist', 'comment'];

export type ImportedHtml = { title: string; content: Y.Doc; dropped: DroppedKind[] };

const IMAGES = 'img, svg, picture';

/** The content schema, reading black text too: in our own export, someone chose it. */
const ownExportSchema = getSchema(
  contentExtensions.map((extension) =>
    extension.name === TextColor.name ? TextColor.configure({ keepBlack: true }) : extension,
  ),
);

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function fileStem(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? fileName : fileName.slice(0, dot);
}

/** A title as it was typed; only line breaks go, which another program may have added. */
function onOneLine(text: string): string {
  return text.trim().replace(/\s*[\r\n]\s*/g, ' ');
}

/** The title heading of our own export, else `<title>`, else the file name (design, step 1). */
function takeTitle(page: Document, fileName: string): string {
  const heading = page.querySelector(`[${TITLE_ATTRIBUTE}]`);
  heading?.remove();
  const title = heading === null ? collapse(page.title) : onOneLine(heading.textContent);
  return limitTitle(title === '' ? collapse(fileStem(fileName)) : title);
}

/** Direction comes from each block's text, never from the file (import/export design, A). */
function dropDirection(root: Element): void {
  for (const element of root.querySelectorAll<HTMLElement>('[dir]')) {
    element.removeAttribute('dir');
  }
  for (const element of root.querySelectorAll<HTMLElement>('[style]')) {
    element.style.removeProperty('direction');
    element.style.removeProperty('text-align');
    if (element.style.length === 0) element.removeAttribute('style');
  }
}

/**
 * An HTML file as new content (import/export design, "importHtml"), parsed inertly: nothing in
 * it runs or loads.
 */
export function importHtml(html: string, fileName: string): ImportedHtml {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const title = takeTitle(page, fileName);
  const dropped = new Set<DroppedKind>();
  // Our own export needs no cleaning: everything it writes, the schema already reads.
  const ours =
    page.querySelector(`meta[name="generator"][content="${COAUTHOR_GENERATOR}"]`) !== null;
  if (!ours) {
    const { checklistLost, commentsLost } = cleanGoogleDocs(page);
    if (checklistLost) dropped.add('checklist');
    if (commentsLost) dropped.add('comment');
  }
  const body = page.body;
  const images = body.querySelectorAll(IMAGES);
  if (images.length > 0) dropped.add('image');
  for (const image of images) image.remove();
  // Tables stay: their cells' text comes in as paragraphs.
  if (body.querySelector('table') !== null) dropped.add('table');
  dropDirection(body);
  // In our own export every space and tab is one someone typed. Elsewhere they collapse, as HTML
  // shows them.
  const json: unknown = ContentParser.fromSchema(ours ? ownExportSchema : contentSchema)
    .parse(body, { preserveWhitespace: ours })
    .toJSON();
  return {
    title,
    content: prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD),
    dropped: DROPPED_ORDER.filter((kind) => dropped.has(kind)),
  };
}
