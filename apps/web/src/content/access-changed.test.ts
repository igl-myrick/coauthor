import { describe, expect, it } from 'vitest';
import { parseAccessChangedMessage } from './access-changed';

describe('parseAccessChangedMessage', () => {
  it('accepts the read-only message', () => {
    expect(parseAccessChangedMessage('{"type":"access_changed","readOnly":true}')).toBe(true);
  });

  it.each([
    '{"type":"access_changed","readOnly":false}',
    '{"type":"access_changed"}',
    '{"type":"access_changed","readOnly":"true"}',
    '{"type":"outdated_schema","serverVersion":2}',
    'null',
    '[]',
    'true',
    'not json',
  ])('rejects %s', (payload) => {
    expect(parseAccessChangedMessage(payload)).toBe(false);
  });
});
