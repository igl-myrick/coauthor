// How the record of moved text (docs/adr/0006) is stored: one chunk per recorded edit, holding
// the day it was written and its moves as small whole numbers. Any client can write anything
// there, so a chunk that isn't exactly right is skipped whole.

import type { Move } from './text-moves';

export const CHUNK_FORMAT = 1;

/** Clocks and lengths this far are written; Yjs clocks count letters, so none gets near it. */
const WRITABLE = 2 ** 50;
/** The longest number a chunk holds: 8 bytes of 7 bits. */
const MAX_BYTES = 8;
const DAY = 86_400_000;

/** Whole days since 1970-01-01 UTC. */
export function dayOf(time: number): number {
  return Math.floor(time / DAY);
}

export function encodeChunk(moves: readonly Move[], day: number): Uint8Array {
  const clients: number[] = [];
  const indexOf = (client: number): number => {
    const index = clients.indexOf(client);
    return index === -1 ? clients.push(client) - 1 : index;
  };
  for (const [fromClient, , toClient] of moves) {
    indexOf(fromClient);
    indexOf(toClient);
  }
  const out: number[] = [];
  const write = (value: number): void => writeNumber(out, value);
  write(CHUNK_FORMAT);
  // A device clock before 1970 gives a negative day, which the format can't hold.
  write(Math.max(0, day));
  write(clients.length);
  clients.forEach(write);
  let fromEnd = 0;
  let toEnd = 0;
  for (const [fromClient, fromClock, toClient, toClock, length] of moves) {
    if (fromClock >= WRITABLE || toClock >= WRITABLE || length >= WRITABLE) {
      throw new RangeError(
        `A move too far to record: ${JSON.stringify([fromClock, toClock, length])}`,
      );
    }
    write(indexOf(fromClient) * clients.length + indexOf(toClient));
    write(zigzag(fromClock - fromEnd));
    write(zigzag(toClock - toEnd));
    write(length);
    fromEnd = fromClock + length;
    toEnd = toClock + length;
  }
  return Uint8Array.from(out);
}

/** A chunk's day and moves, or null if any of it is wrong. */
export function decodeChunk(bytes: Uint8Array): { day: number; moves: Move[] } | null {
  const reader = { bytes, at: 0 };
  const read = (): number | null => readNumber(reader);
  if (read() !== CHUNK_FORMAT) return null;
  const day = read();
  const count = read();
  if (day === null || count === null || count === 0) return null;
  const clients: number[] = [];
  for (let index = 0; index < count; index++) {
    const client = read();
    if (client === null) return null;
    clients.push(client);
  }
  const moves: Move[] = [];
  let fromEnd = 0;
  let toEnd = 0;
  while (reader.at < bytes.length) {
    const pair = read();
    const fromDelta = read();
    const toDelta = read();
    const length = read();
    if (pair === null || fromDelta === null || toDelta === null || length === null) return null;
    const fromClient = clients[Math.floor(pair / count)];
    const toClient = clients[pair % count];
    if (fromClient === undefined || toClient === undefined) return null;
    const move: Move = [
      fromClient,
      fromEnd + unzigzag(fromDelta),
      toClient,
      toEnd + unzigzag(toDelta),
      length,
    ];
    if (!isMove(move)) return null;
    moves.push(move);
    fromEnd = move[1] + length;
    toEnd = move[3] + length;
  }
  return moves.length === 0 ? null : { day, moves };
}

function writeNumber(out: number[], value: number): void {
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) + 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
}

/** The next number, or null past the end, past 8 bytes or past the largest safe integer. */
function readNumber(reader: { bytes: Uint8Array; at: number }): number | null {
  let value = 0;
  let scale = 1;
  for (let count = 0; count < MAX_BYTES; count++) {
    const byte = reader.bytes[reader.at];
    if (byte === undefined) return null;
    reader.at += 1;
    value += (byte % 0x80) * scale;
    if (!Number.isSafeInteger(value)) return null;
    if (byte < 0x80) return value;
    scale *= 0x80;
  }
  return null;
}

function zigzag(value: number): number {
  return value < 0 ? -2 * value - 1 : 2 * value;
}

function unzigzag(value: number): number {
  return value % 2 === 1 ? -(value + 1) / 2 : value / 2;
}

export function isMove(value: unknown): value is Move {
  if (!Array.isArray(value) || value.length !== 5) return false;
  const [fromClient, fromClock, toClient, toClock, length] = value as unknown[];
  if (!isRun(fromClient, fromClock, length) || !isRun(toClient, toClock, length)) return false;
  // Letters that went are never among those that came.
  const apart = Math.abs((fromClock as number) - (toClock as number));
  return fromClient !== toClient || apart >= (length as number);
}

/** Whether these could name letters. */
export function isRun(client: unknown, clock: unknown, length: unknown): boolean {
  return (
    isCount(client) && isCount(clock) && isCount(length) && length > 0 && isCount(clock + length)
  );
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
