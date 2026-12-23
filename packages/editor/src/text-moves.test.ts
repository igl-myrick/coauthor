import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { dayOf, decodeChunk, encodeChunk } from './text-move-codec';
import {
  readMoves,
  recordMoves,
  TEXT_MOVES_FIELD,
  TextMoves,
  type Budget,
  type Move,
  type TracedLetters,
} from './text-moves';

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

/** Moves as one session wrote them, a chunk each, so a wrong one is skipped on its own. */
function docWith(...moves: Move[]): TextMoves {
  return docWithChunks(...moves.map((move) => encodeChunk([move], 0)));
}

/** Anything, where a session's chunks go. */
function docWithChunks(...chunks: unknown[]): TextMoves {
  const doc = new Y.Doc();
  const session = new Y.Array<unknown>();
  doc.getMap(TEXT_MOVES_FIELD).set('1', session);
  session.push(chunks);
  return new TextMoves(doc);
}

/**
 * The steps `follow` takes with the budget it is given. Stops it with an error far past any
 * limit: a loop that never ended would hold up the whole run.
 */
function stepsTaken(moves: TextMoves, follow: (budget: Budget) => void): number {
  const { steps: given } = moves.newBudget();
  let left = given;
  follow({
    get steps() {
      return left;
    },
    set steps(steps) {
      left = steps;
      if (given - left > 5_000_000) throw new Error('nothing stops it');
    },
  });
  return given - left;
}

const sessions = (doc: Y.Doc) => doc.getMap<Y.Array<Uint8Array>>(TEXT_MOVES_FIELD);
const DAY = dayOf(Date.UTC(2026, 11, 17));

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
    sessions(doc).delete(String(doc.clientID));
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
    const good = encodeChunk([[1, 0, 2, 0, 1]], 0);
    const moves = docWithChunks(
      'move',
      null,
      [1, 0, 9, 0, 1],
      good.slice(0, -1),
      Uint8Array.from([2, ...good.slice(1)]),
      encodeChunk([], 0),
      new Y.Map(),
      good,
    );
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0', '2:0=0']);
  });

  it('skips a session that is not a list of chunks', () => {
    const doc = new Y.Doc();
    const odd = new Y.Map<unknown>();
    sessions(doc).set('5', odd as unknown as Y.Array<Uint8Array>);
    odd.set('0', encodeChunk([[1, 0, 2, 0, 1]], 0));
    const strange = new Y.Array<unknown>();
    sessions(doc).set('6', strange as Y.Array<Uint8Array>);
    strange.push(['text', encodeChunk([[1, 0, 3, 0, 1]], 0)]);
    expect(letters(new TextMoves(doc).follow([run(1, 0, 1)]))).toEqual(['1:0=0', '3:0=0']);
  });

  it('skips a move onto its own letters, which no edit makes', () => {
    const moves = docWith([1, 0, 1, 1, 3]);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0']);
  });

  it('does a bounded amount of work, for every thread together', () => {
    // Pairs that lead one letter on each time round, a thousand times over.
    const moves = docWith(
      ...Array.from({ length: 1000 }, (_, index): Move[] => [
        [1, 0, 2, index, 1e9],
        [2, index, 1, 1, 1e9],
      ]).flat(),
    );
    const steps = stepsTaken(moves, (budget) => {
      for (let thread = 0; thread < 200; thread++) moves.follow([run(1, thread, 1)], budget);
    });
    // It runs into the limit for all, 400,000, and stops soon after.
    expect(steps).toBeGreaterThanOrEqual(400_000);
    expect(steps).toBeLessThan(410_000);
  });

  it('stops following moves that never end', () => {
    // Each step leads one letter on, for a billion steps.
    const moves = docWith([1, 0, 1, 1, 1e9], [1, 0, 2, 0, 1e9], [2, 0, 1, 5, 1e9]);
    const steps = stepsTaken(moves, (budget) => {
      moves.follow([run(1, 0, 1)], budget);
    });
    // It runs into the limit for one thread, 100,000, and stops soon after.
    expect(steps).toBeGreaterThanOrEqual(100_000);
    expect(steps).toBeLessThan(101_000);
  });

  it('stops hearing once destroyed', () => {
    const doc = new Y.Doc();
    const moves = new TextMoves(doc);
    moves.destroy();
    recordMoves(doc, [[1, 0, 2, 0, 1]]);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0']);
  });
});

describe('storing', () => {
  it('records each session under its own client ID, dated', () => {
    const docs = [1, 2].map((clientID) => Object.assign(new Y.Doc(), { clientID }));
    recordMoves(docs[0] as Y.Doc, [[9, 0, 1, 0, 2]], Date.UTC(2026, 11, 17, 10));
    recordMoves(docs[1] as Y.Doc, [[9, 4, 2, 0, 3]], Date.UTC(2026, 11, 17, 23));
    syncBothWays(docs);
    for (const doc of docs) {
      expect([...sessions(doc).keys()].sort()).toEqual(['1', '2']);
      for (const session of sessions(doc).values()) {
        expect(session.length).toBe(1);
        expect(decodeChunk(session.get(0))?.day).toBe(DAY);
      }
    }
    expect(readMoves(docs[0] as Y.Doc)).toEqual([
      [9, 0, 1, 0, 2],
      [9, 4, 2, 0, 3],
    ]);
    expect(readMoves(docs[1] as Y.Doc)).toEqual(readMoves(docs[0] as Y.Doc));
  });

  it('keeps every chunk when two devices record at once', () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const docs = [1, 2].map((clientID) => Object.assign(new Y.Doc(), { clientID }));
      const watched = docs.map((doc) => new TextMoves(doc));
      recordMoves(docs[0] as Y.Doc, [[9, 0, 1, 0, 2]]);
      recordMoves(docs[1] as Y.Doc, [[9, 0, 2, 0, 2]]);
      recordMoves(docs[0] as Y.Doc, [[1, 0, 1, 10, 2]]);
      recordMoves(docs[1] as Y.Doc, [[2, 0, 2, 10, 2]]);
      const [first, second] = order.map((index) => docs[index]) as [Y.Doc, Y.Doc];
      Y.applyUpdate(second, Y.encodeStateAsUpdate(first));
      Y.applyUpdate(first, Y.encodeStateAsUpdate(second));
      for (const doc of docs) expect(readMoves(doc)).toHaveLength(4);
      const reached = watched.map((moves) => letters(moves.follow([run(9, 0, 2)])));
      expect(reached[0]).toHaveLength(10);
      expect(reached[1]).toEqual(reached[0]);
    }
  });

  it('adds to its own session, one chunk an edit', () => {
    const doc = Object.assign(new Y.Doc(), { clientID: 7 });
    recordMoves(doc, [[1, 0, 7, 0, 1]]);
    recordMoves(doc, [
      [1, 1, 7, 1, 1],
      [1, 2, 7, 2, 1],
    ]);
    expect([...sessions(doc).keys()]).toEqual(['7']);
    expect(sessions(doc).get('7')?.length).toBe(2);
  });

  it('records into a session that something else took the place of', () => {
    const doc = Object.assign(new Y.Doc(), { clientID: 7 });
    sessions(doc).set('7', new Y.Map() as unknown as Y.Array<Uint8Array>);
    recordMoves(doc, [[1, 0, 7, 0, 1]]);
    expect(readMoves(doc)).toEqual([[1, 0, 7, 0, 1]]);
  });

  it('rereads everything when a session is taken away', () => {
    const doc = Object.assign(new Y.Doc(), { clientID: 7 });
    const moves = new TextMoves(doc);
    recordMoves(doc, [[1, 0, 7, 0, 1]]);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0', '7:0=0']);
    const version = moves.version;
    sessions(doc).delete('7');
    expect(moves.version).toBeGreaterThan(version);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0']);
  });

  it('rereads everything when a chunk is taken away', () => {
    const doc = Object.assign(new Y.Doc(), { clientID: 7 });
    const moves = new TextMoves(doc);
    recordMoves(doc, [[1, 0, 7, 0, 1]]);
    recordMoves(doc, [[2, 0, 7, 5, 1]]);
    sessions(doc).get('7')?.delete(0, 1);
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0']);
    expect(letters(moves.follow([run(2, 0, 1)]))).toEqual(['2:0=0', '7:5=0']);
  });

  it('ignores an old textMoves array', () => {
    const doc = new Y.Doc();
    doc.getArray('textMoves').push([[1, 0, 2, 0, 1]]);
    expect(letters(new TextMoves(doc).follow([run(1, 0, 1)]))).toEqual(['1:0=0']);
    expect(readMoves(doc)).toEqual([]);
  });

  it('is never taken back by undo', () => {
    const doc = Object.assign(new Y.Doc(), { clientID: 7 });
    const undo = new Y.UndoManager([doc.getXmlFragment('default'), sessions(doc)]);
    doc.getXmlFragment('default').insert(0, [new Y.XmlText('Hello')]);
    recordMoves(doc, [[1, 0, 7, 0, 1]]);
    undo.undo();
    expect(readMoves(doc)).toEqual([[1, 0, 7, 0, 1]]);
  });
});

function syncBothWays(docs: Y.Doc[]): void {
  const [a, b] = docs as [Y.Doc, Y.Doc];
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
}

it('writes nothing for no moves', () => {
  const doc = new Y.Doc();
  let updates = 0;
  doc.on('update', () => (updates += 1));
  recordMoves(doc, []);
  expect(updates).toBe(0);
});

describe('a very large record', () => {
  const many = (count: number): Move[] =>
    Array.from({ length: count }, (_, index): Move => [1, index * 2, 2, index * 2, 1]);

  it('reads one chunk of 200,000 moves', () => {
    const moves = docWithChunks(encodeChunk(many(200_000), 0));
    expect(letters(moves.follow([run(1, 0, 1)]))).toEqual(['1:0=0', '2:0=0']);
  });

  it('reads a session of 200,000 moves, as it was recorded and when opened again', () => {
    const doc = Object.assign(new Y.Doc(), { clientID: 2 });
    const watched = new TextMoves(doc);
    const all = many(200_000);
    for (let at = 0; at < all.length; at += 100) recordMoves(doc, all.slice(at, at + 100));
    expect(readMoves(doc)).toHaveLength(200_000);
    expect(letters(watched.follow([run(1, 2, 1)]))).toEqual(['1:2=0', '2:2=0']);
    const opened = new Y.Doc();
    Y.applyUpdate(opened, Y.encodeStateAsUpdate(doc));
    expect(letters(new TextMoves(opened).follow([run(1, 2, 1)]))).toEqual(['1:2=0', '2:2=0']);
  });
});
