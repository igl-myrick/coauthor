import { describe, expect, it } from 'vitest';
import { parseDocumentName } from './document-name';

const id = '01938a5e-7c2b-7d3e-9f40-123456789abc';

describe('parseDocumentName', () => {
  it('parses a content name', () => {
    expect(parseDocumentName(`doc:${id}`)).toEqual({ documentId: id, kind: 'content' });
  });

  it('parses a comments name', () => {
    expect(parseDocumentName(`doc:${id}:comments`)).toEqual({ documentId: id, kind: 'comments' });
  });

  it.each([
    ['uppercase hex', `doc:${id.toUpperCase()}`],
    ['no doc: prefix', id],
    ['a misspelled kind', `doc:${id}:comment`],
    ['a trailing space', `doc:${id} `],
    ['an extra part', `doc:${id}:comments:x`],
    ['a 35-character id', `doc:${id.slice(0, -1)}`],
    ['an empty name', ''],
  ])('refuses %s', (_label, name) => {
    expect(parseDocumentName(name)).toBeNull();
  });
});
