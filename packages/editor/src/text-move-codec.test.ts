import { describe, expect, it } from 'vitest';
import { dayOf, decodeChunk, encodeChunk } from './text-move-codec';
import type { Move } from './text-moves';

describe('chunks', () => {
  it('reads back what it wrote', () => {
    const moves: Move[] = [
      [3_000_000_000, 5, 7, 0, 2],
      [3_000_000_000, 40, 7, 2, 9],
      [12, 1, 7, 11, 1],
    ];
    expect(decodeChunk(encodeChunk(moves, 20_804))).toEqual({ day: 20_804, moves });
  });

  it('reads back clocks that go backwards and the largest it writes', () => {
    const moves: Move[] = [
      [1, 2 ** 50 - 10, 2, 900, 10],
      [1, 0, 2, 0, 1],
    ];
    expect(decodeChunk(encodeChunk(moves, 0))).toEqual({ day: 0, moves });
  });

  it('writes a restyled paragraph run in under 6 bytes a move', () => {
    const moves: Move[] = Array.from({ length: 600 }, (_, i) => [1, i * 102, 2, i * 100, 98]);
    expect(encodeChunk(moves, 1).length).toBeLessThan(600 * 6);
  });

  it.each([
    ['an unknown format', [2, 1, 1, 1, 0, 0, 0, 1]],
    ['a varint that never ends', [1, 1, 1, 1, 0, 0, 0, 0x80]],
    ['a client index out of range', [1, 1, 1, 1, 5, 0, 0, 1]],
    ['no moves', [1, 1, 1, 1]],
    ['no clients', [1, 1, 0, 0, 0, 0, 1]],
    ['a move cut short', [1, 1, 1, 1, 0, 0, 4]],
    ['a move onto its own letters', [1, 1, 1, 1, 0, 0, 2, 3]],
    ['nothing', []],
  ])('skips %s', (_, bytes) => {
    expect(decodeChunk(Uint8Array.from(bytes))).toBeNull();
  });

  it('skips a value past the largest safe integer', () => {
    const big = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f];
    expect(decodeChunk(Uint8Array.from([1, 1, 1, ...big, 0, 0, 0, 1]))).toBeNull();
  });

  it('skips a varint longer than 8 bytes', () => {
    const long = [0x81, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0];
    expect(decodeChunk(Uint8Array.from([1, ...long, 1, 1, 0, 0, 0, 1]))).toBeNull();
  });

  it('skips a clock that goes below zero', () => {
    // From clock 0 - 1.
    expect(decodeChunk(Uint8Array.from([1, 1, 1, 1, 0, 1, 0, 1]))).toBeNull();
  });

  it('refuses to write a clock it cannot read back', () => {
    expect(() => encodeChunk([[1, 2 ** 50, 2, 0, 1]], 1)).toThrow();
    expect(() => encodeChunk([[1, 0, 2, 0, 2 ** 50]], 1)).toThrow();
  });

  it('counts days in UTC', () => {
    expect(dayOf(Date.UTC(2026, 11, 17, 23, 59))).toBe(20_804);
    expect(dayOf(Date.UTC(2026, 11, 17))).toBe(20_804);
  });
});

describe('days before 1970', () => {
  it('writes a device clock before 1970 as day 0, which reads back', () => {
    const moves: Move[] = [[1, 0, 2, 0, 3]];
    expect(decodeChunk(encodeChunk(moves, dayOf(Date.UTC(1969, 11, 1))))).toEqual({
      day: 0,
      moves,
    });
  });
});
