import { describe, expect, it } from 'vitest';
import { uuidv7 } from './uuid';

const LAYOUT = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('uuidv7', () => {
  it('has the version-7 layout', () => {
    expect(uuidv7()).toMatch(LAYOUT);
  });

  it('encodes the timestamp in the first 48 bits', () => {
    const now = 1_733_270_400_123;
    const id = uuidv7(now);
    expect(parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(now);
  });

  it('sorts later milliseconds after earlier ones', () => {
    expect(uuidv7(1000) < uuidv7(1001)).toBe(true);
    expect(uuidv7(1000) < uuidv7(2 ** 48 - 1)).toBe(true);
  });

  it('stays valid and unique within one millisecond', () => {
    const now = Date.now();
    const ids = Array.from({ length: 10_000 }, () => uuidv7(now));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(LAYOUT);
  });
});
