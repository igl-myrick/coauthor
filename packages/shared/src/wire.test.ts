import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  ACCESS_GRANT_ROW_KEYS,
  DOCUMENT_ROW_KEYS,
  DOCUMENT_USER_STATE_ROW_KEYS,
  MUTATION_OPS,
  PROFILE_ROW_KEYS,
  type AccessGrantRow,
  type DocumentRow,
  type DocumentUserStateRow,
  type MutationOp,
  type ProfileRow,
} from './index';

// The key lists are checked against the database by packages/db-tests; these checks
// keep each list in step with its type, in both directions.
describe('wire format key lists', () => {
  it('list exactly the keys of their row types', () => {
    expectTypeOf<(typeof DOCUMENT_ROW_KEYS)[number]>().toEqualTypeOf<keyof DocumentRow>();
    expectTypeOf<(typeof ACCESS_GRANT_ROW_KEYS)[number]>().toEqualTypeOf<keyof AccessGrantRow>();
    expectTypeOf<(typeof DOCUMENT_USER_STATE_ROW_KEYS)[number]>().toEqualTypeOf<
      keyof DocumentUserStateRow
    >();
    expectTypeOf<(typeof PROFILE_ROW_KEYS)[number]>().toEqualTypeOf<keyof ProfileRow>();
    expectTypeOf<(typeof MUTATION_OPS)[number]>().toEqualTypeOf<MutationOp>();
  });

  it('have no duplicates', () => {
    for (const keys of [
      DOCUMENT_ROW_KEYS,
      ACCESS_GRANT_ROW_KEYS,
      DOCUMENT_USER_STATE_ROW_KEYS,
      PROFILE_ROW_KEYS,
      MUTATION_OPS,
    ]) {
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});
