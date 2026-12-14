import { describe, expect, it } from 'vitest';
import type { Access } from './access';
import { decide } from './recheck';

function admitted(readOnly: boolean, outdatedSchema = false): Access {
  return { ok: true, documentId: 'd', kind: 'content', readOnly, outdatedSchema };
}

describe('decide', () => {
  it.each(['forbidden', 'trashed', 'not_found'] as const)(
    'closes a refused connection with %s',
    (reason) => {
      expect(decide(false, { ok: false, reason })).toEqual({ kind: 'close', reason });
      expect(decide(true, { ok: false, reason })).toEqual({ kind: 'close', reason });
    },
  );

  it('makes a writer read-only when write access is lowered', () => {
    expect(decide(false, admitted(true))).toEqual({ kind: 'read_only' });
  });

  it('asks a read-only connection to reconnect when write access is raised', () => {
    expect(decide(true, admitted(false))).toEqual({ kind: 'close', reason: 'reconnect' });
  });

  it('does nothing when the mode is unchanged', () => {
    expect(decide(false, admitted(false))).toEqual({ kind: 'none' });
    expect(decide(true, admitted(true))).toEqual({ kind: 'none' });
  });

  it('leaves an outdated client read-only without a reconnect', () => {
    expect(decide(true, admitted(true, true))).toEqual({ kind: 'none' });
  });
});
