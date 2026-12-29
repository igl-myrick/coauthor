import { uuidv7, type Uuid } from '@coauthor/shared';
import type { WaitingDocument } from '@coauthor/sync';
import { describe, expect, test } from 'vitest';
import type { ConnectionState } from '../content/connection-state';
import type { OpenDocument } from '../content/content-manager';
import { judge, syncStatus, type SyncKind } from './sync-rules';

const a = uuidv7();
const b = uuidv7();

describe('syncStatus', () => {
  type Facts = Parameters<typeof syncStatus>[0];
  const facts: Facts = {
    hasSession: true,
    online: true,
    health: 'working',
    waiting: new Set(),
    stuck: new Set(),
    starting: false,
  };
  const onlyA = { waiting: new Set([a]) };
  const bStuck = { waiting: new Set([a, b]), stuck: new Set([b]) };

  test.each<[string, Partial<Facts>, SyncKind, Uuid[]]>([
    [
      'no session, offline, two waiting',
      { hasSession: false, online: false, ...bStuck },
      'signed-out',
      [a, b],
    ],
    ['session not known yet', { hasSession: null }, 'synced', []],
    [
      'offline, failing, two waiting',
      { online: false, health: 'failing', ...bStuck },
      'offline',
      [a, b],
    ],
    ['paused, one waiting', { health: 'paused', ...onlyA }, 'not-syncing', [a]],
    ['no worker', { health: 'none' }, 'not-syncing', []],
    ['failing, one waiting', { health: 'failing', ...onlyA }, 'unreachable', [a]],
    ['two waiting, one stuck', bStuck, 'waiting', [b]],
    ['one waiting', onlyA, 'syncing', []],
    ['not read yet', { waiting: null }, 'syncing', []],
    ['unknown, starting', { health: 'unknown', starting: true }, 'syncing', []],
    ['unknown, not starting', { health: 'unknown' }, 'own-synced', []],
    ['unknown, not starting, one waiting', { health: 'unknown', ...onlyA }, 'syncing', []],
    ['nothing to say', {}, 'synced', []],
  ])('%s', (_name, given, kind, counted) => {
    expect(syncStatus({ ...facts, ...given })).toEqual({ kind, counted: new Set(counted) });
  });
});

describe('judge', () => {
  const IN: ConnectionState = {
    kind: 'connected',
    readOnly: false,
    synced: true,
    unsyncedChanges: 0,
  };
  const UNSYNCED: ConnectionState = { ...IN, synced: false };
  const OFFLINE: ConnectionState = { kind: 'offline' };

  const waiting = (overrides: Partial<WaitingDocument>): WaitingDocument => ({
    documentId: a,
    mutationIds: [],
    content: [],
    unsaved: false,
    ...overrides,
  });
  const open = (content: ConnectionState, comments: ConnectionState = IN): OpenDocument => ({
    documentId: a,
    content,
    comments,
  });
  const content = waiting({ content: [{ kind: 'content', last: 1 }] });
  const comments = waiting({ content: [{ kind: 'comments', last: 1 }] });
  const both = waiting({ content: [...content.content, ...comments.content] });
  const unsaved = waiting({ unsaved: true });
  const renamed = { mutationIds: [b] };

  test.each<[string, WaitingDocument, OpenDocument | undefined, ReturnType<typeof judge>]>([
    ['not open', content, undefined, 'waiting'],
    ['a rename too, all in', { ...content, ...renamed }, open(IN), 'waiting'],
    ['a rename too, offline', { ...content, ...renamed }, open(OFFLINE, OFFLINE), 'waiting'],
    ['content in', content, open(IN), 'in'],
    ['content in, though the comments are offline', content, open(IN, OFFLINE), 'in'],
    ['content read-only', content, open({ ...IN, readOnly: true }), 'waiting'],
    ['content not synced', content, open(UNSYNCED), 'waiting'],
    ['content with unsynced changes', content, open({ ...IN, unsyncedChanges: 1 }), 'waiting'],
    ['content connecting', content, open({ kind: 'connecting' }), 'waiting'],
    ['content offline', content, open(OFFLINE), 'disconnected'],
    ['content unavailable', content, open({ kind: 'unavailable' }), 'disconnected'],
    ['content in, comments not synced', both, open(IN, UNSYNCED), 'waiting'],
    ['content in, comments offline', both, open(IN, OFFLINE), 'disconnected'],
    [
      'comments in, though the content is read-only',
      comments,
      open({ ...IN, readOnly: true }),
      'in',
    ],
    ['a failed save, both in', unsaved, open(IN, IN), 'in'],
    ['a failed save, content not synced', unsaved, open(UNSYNCED, IN), 'waiting'],
    ['a failed save, comments not synced', unsaved, open(IN, UNSYNCED), 'waiting'],
  ])('%s', (_name, document, connections, verdict) => {
    expect(judge(document, connections)).toBe(verdict);
  });
});
