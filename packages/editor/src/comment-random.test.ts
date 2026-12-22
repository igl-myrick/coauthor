// @vitest-environment jsdom
// Random offline edits around one comment thread (comments design, "Tests"): three devices edit,
// undo and exchange now and then, in runs that fixed seeds and client IDs repeat exactly.
import { readThreads } from './comments';
import { expect, test } from 'vitest';
import {
  device,
  exchange,
  forgetUndo,
  newUndoStep,
  syncAll,
  type Device,
} from './test/comment-devices';

const SEEDS = 200;
const CONTENT = [0, 1, 2, 3]
  .map((block) => `<p>${[0, 1, 2, 3, 4, 5].map((word) => `w${block}${word}`).join(' ')}</p>`)
  .join('');

type Random = { below: (limit: number) => number; chance: (odds: number) => boolean };

function randomFrom(seed: number): Random {
  let state = seed * 7919;
  const next = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  return { below: (limit) => Math.floor(next() * limit), chance: (odds) => next() < odds };
}

/** ProseMirror's own error for a join it can't make, which is not about comments. */
class ImpossibleEdit extends Error {}

const EDITS: Record<string, (on: Device, at: number, random: Random) => void> = {
  Enter: (on, at) => on.editor.chain().setTextSelection(at).splitBlock().run(),
  join: (on, at) =>
    on.editor.chain().setTextSelection(at).selectTextblockStart().joinBackward().run(),
  heading: (on, at) => on.editor.chain().setTextSelection(at).toggleHeading({ level: 1 }).run(),
  list: (on, at) => on.editor.chain().setTextSelection(at).toggleBulletList().run(),
  type: (on, at) => on.editor.chain().setTextSelection(at).insertContent(' typed ').run(),
  delete: (on, at, random) =>
    on.editor
      .chain()
      .setTextSelection({ from: at, to: Math.min(end(on), at + 1 + random.below(4)) })
      .deleteSelection()
      .run(),
  bold: (on, at) =>
    on.editor
      .chain()
      .setTextSelection({ from: at, to: Math.min(end(on), at + 6) })
      .toggleBold()
      .run(),
  task: (on, at) => on.editor.chain().setTextSelection(at).toggleTaskList().run(),
  numbered: (on, at) => on.editor.chain().setTextSelection(at).toggleOrderedList().run(),
  quote: (on, at) => on.editor.chain().setTextSelection(at).toggleBlockquote().run(),
  undo: (on) => on.editor.commands.undo(),
};
const end = (on: Device) => on.editor.state.doc.content.size - 1;

function edit(name: string, on: Device, random: Random): void {
  const at = 1 + random.below(Math.max(1, end(on) - 1));
  try {
    EDITS[name]?.(on, at, random);
  } catch (error) {
    if (error instanceof Error && /^Cannot join \w+ onto \w+$/.test(error.message)) {
      throw new ImpossibleEdit(error.message);
    }
    throw error;
  }
}

/** One run. Null when it ended early: the phrase was gone before the comment, or a join failed. */
function run(seed: number): { shows: string; phrase: string; phraseThere: boolean } | null {
  const random = randomFrom(seed);
  const devices = [1, 2, 3].map((clientId) => device({ clientId }));
  const [first] = devices;
  if (first === undefined) throw new Error('expected a device');
  const steps: string[] = [];
  const where = () => `seed ${seed}: ${steps.join(', ')}`;
  try {
    first.editor.commands.setContent(CONTENT);
    forgetUndo(first);
    syncAll(devices);
    const block = random.below(4);
    const phrase = `w${block}2 w${block}3`;
    const start = random.below(5);
    for (let step = 0; step < 14; step++) {
      if (step === start) {
        if (!first.editor.getText({ blockSeparator: '\n' }).includes(phrase)) return null;
        first.comment(phrase);
        steps.push('1 comments');
        continue;
      }
      const on = devices[random.below(3)] ?? first;
      const names = [...Object.keys(EDITS), 'content', 'comments'];
      const name = names[random.below(names.length)] ?? 'undo';
      steps.push(`${on.content.clientID} ${name}`);
      if (name === 'content' || name === 'comments') {
        const other = devices[random.below(3)] ?? first;
        if (other !== on) exchange(name, on, other);
      } else {
        edit(name, on, random);
      }
      if (random.chance(0.4)) newUndoStep(on);
    }
    syncAll(devices);

    const shows = devices.map((each) => each.shows());
    expect(new Set(shows).size, `devices disagree, ${where()}: ${shows.join(' / ')}`).toBe(1);
    for (const each of devices) {
      expect(readThreads(each.comments), `the comment changed, ${where()}`).toMatchObject([
        { id: 'thread', quote: phrase, resolved: null, comments: [{ body: `About ${phrase}` }] },
      ]);
    }
    const shown = shows[0] ?? '';
    expect(shown, `text never arrived, ${where()}`).not.toBe('waiting');
    // As far as a phrase may stretch, and its line breaks.
    expect(shown.length, `too long, ${where()}`).toBeLessThanOrEqual(2 * phrase.length + 250);
    const text = first.editor.getText({ blockSeparator: '\n' });
    return { shows: shown, phrase, phraseThere: text.includes(phrase) };
  } catch (error) {
    if (error instanceof ImpossibleEdit) return null;
    if (error instanceof Error && !error.message.includes('seed')) {
      throw new Error(`${where()}: ${error.message}`, { cause: error });
    }
    throw error;
  } finally {
    for (const each of devices) each.destroy();
  }
}

test('random offline edits never confuse, lose or spread a thread', { timeout: 120_000 }, () => {
  let finished = 0;
  const lost: number[] = [];
  const partial: string[] = [];
  for (let seed = 1; seed <= SEEDS; seed++) {
    const result = run(seed);
    if (result === null) continue;
    finished += 1;
    if (!result.phraseThere) continue;
    if (result.shows === 'detached') lost.push(seed);
    else if (!result.shows.includes(result.phrase)) partial.push(`${seed}: ${result.shows}`);
  }
  expect(finished).toBeGreaterThanOrEqual(0.9 * SEEDS);
  expect(lost).toEqual([]);
  // Found: 44 of 2,956 runs (1.5%), on another copy with text typed inside it, or a letter off.
  expect(partial.length, partial.join(', ')).toBeLessThanOrEqual(0.03 * finished);
});
