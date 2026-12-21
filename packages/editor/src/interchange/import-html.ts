import { limitTitle } from '@coauthor/shared';
import { generateJSON } from '@tiptap/core';
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap';
import type * as Y from 'yjs';
import { CONTENT_FIELD, contentExtensions, contentSchema } from '../content-extensions';
import { COAUTHOR_GENERATOR, TITLE_ATTRIBUTE } from './export-html';
import { cleanGoogleDocs } from './google-docs';

/** Content an import leaves out, named in the new document's banner, in this order. */
export type DroppedKind = 'image' | 'table' | 'checklist';

const DROPPED_ORDER: readonly DroppedKind[] = ['image', 'table', 'checklist'];

export type ImportedHtml = { title: string; content: Y.Doc; dropped: DroppedKind[] };

const IMAGES = 'img, svg, picture';

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function fileStem(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? fileName : fileName.slice(0, dot);
}

/** The title heading of our own export, else `<title>`, else the file name (design, step 1). */
function takeTitle(page: Document, fileName: string): string {
  const heading = page.querySelector(`[${TITLE_ATTRIBUTE}]`);
  let title: string;
  if (heading !== null) {
    title = heading.textContent;
    heading.remove();
  } else {
    title = page.title;
  }
  if (collapse(title) === '') title = fileStem(fileName);
  return limitTitle(collapse(title));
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
  const ours = page.querySelector(`meta[name="generator"][content="${COAUTHOR_GENERATOR}"]`);
  if (ours === null && cleanGoogleDocs(page).checklistLost) dropped.add('checklist');
  const body = page.body;
  const images = body.querySelectorAll(IMAGES);
  if (images.length > 0) dropped.add('image');
  for (const image of images) image.remove();
  // Tables stay: their cells' text comes in as paragraphs.
  if (body.querySelector('table') !== null) dropped.add('table');
  dropDirection(body);
  const json = generateJSON(body.innerHTML, contentExtensions);
  return {
    title,
    content: prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD),
    dropped: DROPPED_ORDER.filter((kind) => dropped.has(kind)),
  };
}
