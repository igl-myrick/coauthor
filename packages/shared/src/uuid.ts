// UUIDv7 (RFC 9562 §5.7) for every client-generated ID (spec §6, CLAUDE.md "Offline and
// sync rules"). The server checks the layout with `public._is_uuidv7`.

import type { Uuid } from './rows';

// Node 24 and every browser provide Web Crypto as a global; this package has no DOM lib,
// so the one function used is typed here.
declare const crypto: { getRandomValues<T extends Uint8Array>(array: T): T };

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/**
 * A new UUIDv7: a 48-bit Unix-millisecond timestamp, then random bits. IDs from the same
 * millisecond are in random order: nothing orders by ID (the outbox uses `createdAt`).
 */
export function uuidv7(now: number = Date.now()): Uuid {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // Arithmetic rather than bitwise shifts, which truncate to 32 bits.
  let ms = now;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => HEX[b]!).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
