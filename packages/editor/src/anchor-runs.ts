// Building an anchor from runs of letters. Used only inside this package.

import { MAX_ANCHOR_RUNS, type Anchor } from './comment-threads';
import type { LetterRun } from './text-moves';

/** Adds letters at the end, to the last run when they follow on from it. */
export function appendRun(runs: LetterRun[], { client, clock, length }: LetterRun): void {
  const last = runs.at(-1);
  if (last?.client === client && last.clock + last.length === clock) last.length += length;
  else runs.push({ client, clock, length });
}

/** The anchor naming these runs; of too many, those at the start and end. */
export function anchorOfRuns(runs: readonly LetterRun[]): Anchor {
  const half = MAX_ANCHOR_RUNS / 2;
  const kept =
    runs.length <= MAX_ANCHOR_RUNS ? runs : [...runs.slice(0, half), ...runs.slice(-half)];
  return kept.flatMap(({ client, clock, length }) => [client, clock, length]);
}
