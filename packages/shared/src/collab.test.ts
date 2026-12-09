import { describe, expect, it } from 'vitest';
import { documentName, isFinalRefusal, parseDocumentName, REFUSAL_REASONS } from './collab';

const id = '01938a5e-7c2b-7d3e-9f40-123456789abc';

describe('documentName', () => {
  it('names content and comments', () => {
    expect(documentName(id, 'content')).toBe(`doc:${id}`);
    expect(documentName(id, 'comments')).toBe(`doc:${id}:comments`);
  });

  it('round-trips through parseDocumentName', () => {
    for (const kind of ['content', 'comments'] as const) {
      expect(parseDocumentName(documentName(id, kind))).toEqual({ documentId: id, kind });
    }
  });
});

describe('parseDocumentName', () => {
  it.each([
    ['no prefix', id],
    ['uppercase hex', `doc:${id.toUpperCase()}`],
    ['a misspelled kind', `doc:${id}:comment`],
    ['a trailing space', `doc:${id} `],
    ['an extra part', `doc:${id}:comments:x`],
    ['a 35-character id', `doc:${id.slice(0, -1)}`],
    ['an empty name', ''],
  ])('rejects %s', (_, name) => {
    expect(parseDocumentName(name)).toBeNull();
  });
});

describe('isFinalRefusal', () => {
  it('is true for access decisions only', () => {
    const final = REFUSAL_REASONS.filter(isFinalRefusal);
    expect(final).toEqual(['invalid_name', 'not_found', 'forbidden', 'trashed']);
  });

  it('is false for a reason a newer server might send', () => {
    expect(isFinalRefusal('something_new')).toBe(false);
  });
});
