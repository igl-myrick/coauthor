import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { recordMoves, TEXT_MOVES_FIELD, TextMoves, type TracedLetters } from './text-moves';

const run = (client: number, clock: number, length: number) => ({ client, clock, length });

/** The letters found, as `client:clock=rank`. */
function letters(traced: TracedLetters): string[] {
  const all: string[] = [];
  for (const [client, runs] of traced) {
    for (const { clock, length, rank } of runs) {
      for (let index = 0; index < length; index++) {
        all.push(`${client}:${clock + index}=${rank + index}`);
      }
    }
  }
  return all.sort();
}

function docWith(...moves: unknown[]): TextMoves {
  const doc = new Y.Doc();
  doc.getArray(TEXT_MOVES_FIELD).push(moves);
  return new TextMoves(doc);
}

describe('following letters', () => {
  it('gives the letters themselves when nothing moved', () => {
    expect(letters(docWith().follow([run(1, 5, 2)]))).toEqual(['1:5=0', '1:6=1']);
  });

  it('follows a chain of moves', () => {
    const moves = docWith([1, 5, 2, 0, 2], [2, 0, 3, 7, 2]);
    expect(letters(moves.follow([run(1, 5, 2)]))).toEqual([
      '1:5=0',
      '1:6=1',
      '2:0=0',
      '2:1=1',
      '3:7=0',
      '3:8=1',
    ]);
  });

  it('follows a move back, to another copy of the same text', () => {
    const moves = docWith([1, 5, 2, 0, 1], [1, 5, 3, 0, 1]);
    expect(letters(moves.follow([run(2, 0, 1)]))).toEqual(['1:5=0', '2:0=0', '3:0=0']);
  });

  it('follows only the part that is asked about', () => {
    const moves = docWith([1, 0, 2, 100, 10]);
    expect(letters(moves.follow([run(1, 8, 4)]))).toEqual([
      '1:10=2',
      '1:11=3',
      '1:8=0',
      '1:9=1',
      '2:108=0',
      '2:109=1',
    ]);
  });

  it('finds every move that overlaps, a long early one included', () => {
    const moves = docWith([1, 0, 2, 0, 100], [1, 10, 3, 0, 1], [1, 20, 4, 0, 1]);
    expect(letters(moves.follow([run(1, 50, 1)]))).toEqual(['1:50=0', '2:50=0']);
  });

  it('numbers letters across runs', () => {
    expect(letters(docWith([1, 9, 2, 0, 1]).follow([run(1, 0, 2), run(1, 9, 1)]))).toEqual([
      '1:0=0',
      '1:1=1',
      '1:9=2',
      '2:0=2',
    ]);
  });

  it('keeps the number a letter was given first', () => {
    const moves = docWith([1, 0, 2, 0, 1], [1, 1, 2, 0, 1]);
    expect(letters(moves.follow([run(1, 0, 2)]))).toEqual(['1:0=0', '1:1=1', '2:0=1']);
  });
});

describe('reading', () => {
  it('hears of moves that arrive, and of ones taken away', () => {
    const doc = new Y.Doc();
    const moves = new TextMoves(doc);
    recordMoves(doc, [[1, 0, 2, 0, 1]]);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0', '2:0=0']);
    doc.getArray(TEXT_MOVES_FIELD).delete(0, 1);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0']);
  });

  it('gives the same answer whatever order moves arrived in', () => {
    const docs = [1, 2, 3].map((clientID) => Object.assign(new Y.Doc(), { clientID }));
    recordMoves(docs[0] as Y.Doc, [
      [1, 0, 2, 0, 5],
      [2, 1, 3, 0, 2],
    ]);
    recordMoves(docs[1] as Y.Doc, [
      [1, 2, 3, 0, 3],
      [1, 0, 4, 0, 5],
    ]);
    recordMoves(docs[2] as Y.Doc, [[4, 0, 2, 1, 4]]);
    const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
    const answers = [
      [0, 1, 2],
      [2, 1, 0],
      [1, 2, 0],
    ].map((order) => {
      const doc = new Y.Doc();
      const moves = new TextMoves(doc);
      for (const index of order) Y.applyUpdate(doc, updates[index] as Uint8Array);
      return letters(moves.follow([run(1, 0, 5)]));
    });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  it('skips what is malformed', () => {
    const moves = docWith(
      'move',
      null,
      [1, 0, 9, 0],
      [1, 0, 9, 0, 0],
      [1, 0, 9, 0, 1.5],
      [1, 0, 9, -1, 1],
      [1, 0, 9, '0', 1],
      [1, 0, 9, Number.MAX_SAFE_INTEGER, 2],
      [1, 0, 9, 0, 1, 1],
      new Y.Map(),
      [1, 0, 2, 0, 1],
    );
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0', '2:0=0']);
  });

  it('skips a move onto its own letters, which no edit makes', () => {
    const moves = docWith([1, 0, 1, 1, 3]);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0']);
  });

  it('does a bounded amount of work, for every thread together', () => {
    // Pairs that lead one letter on each time round, a thousand times over.
    const moves = docWith(
      ...Array.from({ length: 1000 }, (_, index) => [
        [1, 0, 2, index, 1e9],
        [2, index, 1, 1, 1e9],
      ]).flat(),
    );
    const started = performance.now();
    const budget = moves.newBudget();
    for (let thread = 0; thread < 200; thread++) moves.follow([run(1, thread, 1)], budget);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('stops following moves that never end', () => {
    // Each step leads one letter on, for a billion steps.
    const moves = docWith([1, 0, 1, 1, 1e9], [1, 0, 2, 0, 1e9], [2, 0, 1, 5, 1e9]);
    const started = performance.now();
    moves.follow([run(1, 0, 1)]);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('stops hearing once destroyed', () => {
    const doc = new Y.Doc();
    const moves = new TextMoves(doc);
    moves.destroy();
    recordMoves(doc, [[1, 0, 2, 0, 1]]);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0']);
  });
});

it('writes nothing for no moves', () => {
  const doc = new Y.Doc();
  let updates = 0;
  doc.on('update', () => (updates += 1));
  recordMoves(doc, []);
  expect(updates).toBe(0);
});
