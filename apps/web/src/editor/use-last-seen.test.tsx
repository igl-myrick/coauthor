import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import type { DocumentRecord } from '@coauthor/sync';
import { renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { useLastSeen } from './use-last-seen';

const AT = '2026-12-02T09:00:00.000Z';
const A = uuidv7();
const USER = uuidv7();

type Given = {
  documentId?: Uuid;
  userId?: Uuid;
  document: DocumentRecord | null | undefined;
  role: Role | null | undefined;
};

function row(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: A,
    title: 'Notes',
    allowCopies: true,
    createdAt: AT,
    updatedAt: AT,
    contentEditedAt: null,
    deletedAt: null,
    deletedBy: null,
    purgedAt: null,
    version: 1,
    changeSeq: 1,
    syncState: 'synced',
    ...overrides,
  };
}

/** What the hook gives after each of `steps`, the last being what is asserted on. */
function after(...steps: [Given, ...Given[]]) {
  const use = ({ documentId = A, userId = USER, document, role }: Given) =>
    useLastSeen(documentId, userId, document, role);
  const { result, rerender } = renderHook(use, { initialProps: steps[0] });
  const results = [result.current];
  for (const step of steps.slice(1)) {
    rerender(step);
    results.push(result.current);
  }
  return results;
}

const last = (...steps: [Given, ...Given[]]) => after(...steps).at(-1);
const GONE = { document: null, role: null };

test('nothing seen yet', () => {
  expect(after({ document: undefined, role: undefined }, GONE)).toEqual([null, null]);
});

test('a purged row is not seen', () => {
  expect(last({ document: row({ purgedAt: AT }), role: 'editor' })).toBeNull();
});

test('kept once the row is gone', () => {
  expect(last({ document: row(), role: 'editor' }, GONE)).toEqual({
    title: 'Notes',
    role: 'editor',
  });
});

test('a trashed row counts', () => {
  expect(last({ document: row({ deletedAt: AT }), role: 'editor' }, GONE)).toEqual({
    title: 'Notes',
    role: 'editor',
  });
});

test('the latest title and role', () => {
  expect(
    last(
      { document: row({ title: 'Old' }), role: 'owner' },
      { document: row({ title: 'New' }), role: 'editor' },
      GONE,
    ),
  ).toEqual({ title: 'New', role: 'editor' });
});

test('the role going first is still known', () => {
  expect(
    last({ document: row(), role: 'owner' }, { document: row(), role: null }, GONE)?.role,
  ).toBe('owner');
});

test('a role known late counts', () => {
  expect(
    last({ document: row(), role: undefined }, { document: row(), role: 'viewer' }, GONE)?.role,
  ).toBe('viewer');
});

test('another document, and back: neither was seen since', () => {
  const documentId = uuidv7();
  expect(
    after({ document: row(), role: 'editor' }, GONE, { documentId, ...GONE }, GONE).slice(2),
  ).toEqual([null, null]);
});

test('another user has not seen it', () => {
  expect(last({ document: row(), role: 'editor' }, { userId: uuidv7(), ...GONE })).toBeNull();
});
