import { describe, expect, expectTypeOf, it } from 'vitest';

describe('toolchain', () => {
  it('applies noUncheckedIndexedAccess to indexed reads', () => {
    const values: number[] = [1];
    expectTypeOf(values[0]).toEqualTypeOf<number | undefined>();
    expect(values[0]).toBe(1);
  });
});
