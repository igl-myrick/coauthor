// Which Yjs letters an editor's document shows, and where: the two sides of the binding, matched
// up. Each letter has a Yjs ID (a client and a clock) that is never used again.

import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import * as Y from 'yjs';
import type { LetterRun } from './text-moves';

/** Letters in a row, on both sides. */
export type PlacedRun = LetterRun & {
  /** Where the first is: in the document, or in its top-level block from that block's start. */
  pos: number;
};

export type LetterBlock = {
  readonly node: ProseMirrorNode;
  readonly type: Y.AbstractType<unknown> | null;
  /** In order, by position in the block. Null when the two sides don't hold the same text. */
  readonly runs: readonly PlacedRun[] | null;
  readonly letters: number;
};

/** A document's letters. Never changed: the next document's are read from it. */
export type DocumentLetters = {
  readonly doc: ProseMirrorNode;
  readonly blocks: readonly LetterBlock[];
  /** For each block, where it starts, and how many letters come before it. */
  readonly starts: readonly number[];
  readonly lettersBefore: readonly number[];
  /** How many blocks at the start and at the end are the ones it was read from. */
  readonly sameBefore: number;
  readonly sameAfter: number;
};

/**
 * Reads a document's letters. Each top-level block that is the same as in `previous`, at the
 * start or the end, is kept from there, so a keystroke reads one block.
 */
export function readLetters(
  doc: ProseMirrorNode,
  fragment: Y.XmlFragment,
  previous?: DocumentLetters,
): DocumentLetters {
  const types = childrenOf(fragment);
  const old = previous?.blocks ?? [];
  const count = doc.childCount;
  const shortest = Math.min(count, old.length);
  const isSame = (block: LetterBlock | undefined, index: number) =>
    block !== undefined &&
    block.runs !== null &&
    block.node === doc.child(index) &&
    block.type === (types[index] ?? null);

  let sameBefore = 0;
  while (sameBefore < shortest && isSame(old[sameBefore], sameBefore)) sameBefore += 1;
  let sameAfter = 0;
  while (
    sameAfter < shortest - sameBefore &&
    isSame(old[old.length - 1 - sameAfter], count - 1 - sameAfter)
  ) {
    sameAfter += 1;
  }

  const blocks = old.slice(0, sameBefore);
  for (let index = sameBefore; index < count - sameAfter; index++) {
    blocks.push(readBlock(doc.child(index), types[index] ?? null));
  }
  // One at a time: spreading a long list into push overflows the stack.
  for (let index = old.length - sameAfter; index < old.length; index++) {
    const block = old[index];
    if (block !== undefined) blocks.push(block);
  }

  const starts: number[] = [];
  const lettersBefore: number[] = [];
  let start = 0;
  let letters = 0;
  for (const block of blocks) {
    starts.push(start);
    lettersBefore.push(letters);
    start += block.node.nodeSize;
    letters += block.letters;
  }
  return { doc, blocks, starts, lettersBefore, sameBefore, sameAfter };
}

/** The letters in blocks `first` up to `end`, by position in the document. */
export function runsOfBlocks(letters: DocumentLetters, first: number, end: number): PlacedRun[] {
  const runs: PlacedRun[] = [];
  for (let index = first; index < end; index++) {
    const start = letters.starts[index] ?? 0;
    for (const run of letters.blocks[index]?.runs ?? []) {
      runs.push({ ...run, pos: start + run.pos });
    }
  }
  return runs;
}

function childrenOf(fragment: Y.XmlFragment): Y.AbstractType<unknown>[] {
  const types: Y.AbstractType<unknown>[] = [];
  for (let item = fragment._start; item !== null; item = item.right) {
    if (!item.deleted && item.content instanceof Y.ContentType) {
      types.push(item.content.type as Y.AbstractType<unknown>);
    }
  }
  return types;
}

function readBlock(node: ProseMirrorNode, type: Y.AbstractType<unknown> | null): LetterBlock {
  const ids: LetterRun[] = [];
  const stored = type === null ? '' : readText(type, ids);
  const runs: PlacedRun[] = [];
  let shown = '';
  let index = 0;
  let used = 0;
  const place = (text: string, pos: number): void => {
    shown += text;
    let done = 0;
    while (done < text.length) {
      const run = ids[index];
      if (run === undefined) return;
      const length = Math.min(text.length - done, run.length - used);
      runs.push({ client: run.client, clock: run.clock + used, length, pos: pos + done });
      done += length;
      used += length;
      if (used === run.length) {
        index += 1;
        used = 0;
      }
    }
  };
  // A position in the block counts from before the block itself.
  node.descendants((child, pos) => {
    if (child.isText) place(child.text ?? '', pos + 1);
  });
  // Also when a letter of two code units was split and Yjs put others there.
  const same = shown === stored;
  return { node, type, runs: same ? runs : null, letters: shown.length };
}

/** A type's text, all the way down, and the IDs of its letters. */
function readText(type: Y.AbstractType<unknown>, ids: LetterRun[]): string {
  let text = '';
  for (let item = type._start; item !== null; item = item.right) {
    if (item.deleted) continue;
    if (item.content instanceof Y.ContentString) {
      text += item.content.str;
      ids.push({ client: item.id.client, clock: item.id.clock, length: item.length });
    } else if (item.content instanceof Y.ContentType) {
      text += readText(item.content.type as Y.AbstractType<unknown>, ids);
    }
  }
  return text;
}
