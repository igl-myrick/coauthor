import type { DroppedKind } from '@coauthor/editor/interchange';

const NAMES: Readonly<Record<DroppedKind, string>> = {
  image: 'images',
  table: 'tables',
  checklist: 'checklists',
  comment: 'comments',
};

const ORDER: readonly DroppedKind[] = ['image', 'table', 'checklist', 'comment'];

/** The import-incomplete banner's words (import/export design, "The banner"). */
export function importIncompleteText(dropped: readonly DroppedKind[]): string {
  const names = ORDER.filter((kind) => dropped.includes(kind)).map((kind) => NAMES[kind]);
  return `Some content wasn't imported: ${names.join(', ')}.`;
}
