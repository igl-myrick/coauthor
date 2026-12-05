import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  ACCESS_GRANT_ROW_KEYS,
  DOCUMENT_ROW_KEYS,
  DOCUMENT_USER_STATE_ROW_KEYS,
  PROFILE_ROW_KEYS,
  type AccessGrantRow,
  type DocumentRow,
  type Timestamp,
} from './index';
import { toCamelKeys, toSnakeKeys, type CamelKeys, type SnakeKeys } from './keys';

describe('key conversion', () => {
  it('derives the camelCase record keys', () => {
    expectTypeOf<keyof CamelKeys<DocumentRow>>().toEqualTypeOf<
      | 'id'
      | 'title'
      | 'allowCopies'
      | 'createdAt'
      | 'updatedAt'
      | 'contentEditedAt'
      | 'deletedAt'
      | 'deletedBy'
      | 'purgedAt'
      | 'version'
      | 'changeSeq'
    >();
    expectTypeOf<
      | 'resourceType'
      | 'resourceId'
      | 'principalType'
      | 'principalId'
      | 'sourceLinkId'
      | 'grantedBy'
      | 'revokedAt'
    >().toExtend<keyof CamelKeys<AccessGrantRow>>();
    expectTypeOf<CamelKeys<DocumentRow>['deletedAt']>().toEqualTypeOf<Timestamp | null>();
    expectTypeOf<SnakeKeys<CamelKeys<DocumentRow>>>().toEqualTypeOf<DocumentRow>();
  });

  it('round-trips every wire row key', () => {
    for (const keys of [
      DOCUMENT_ROW_KEYS,
      ACCESS_GRANT_ROW_KEYS,
      DOCUMENT_USER_STATE_ROW_KEYS,
      PROFILE_ROW_KEYS,
    ]) {
      const row: Record<string, unknown> = Object.fromEntries(keys.map((k, i) => [k, i]));
      const camel = toCamelKeys(row);
      expect(Object.keys(camel).filter((k) => k.includes('_'))).toEqual([]);
      expect(toSnakeKeys(camel)).toEqual(row);
    }
  });

  it('passes unknown keys through', () => {
    expect(toCamelKeys({ id: 'a', future_column: 1 })).toEqual({ id: 'a', futureColumn: 1 });
  });

  it('leaves nested objects alone', () => {
    const payload = { allowCopies: true, ownerGrantId: 'g' };
    const envelope = toSnakeKeys({
      mutationId: 'm',
      op: 'document.create',
      payload,
      baseVersion: null,
    });
    expect(envelope).toEqual({
      mutation_id: 'm',
      op: 'document.create',
      payload: { allowCopies: true, ownerGrantId: 'g' },
      base_version: null,
    });
    expect(envelope.payload).toBe(payload);
  });
});
