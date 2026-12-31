import type { Role } from '@coauthor/shared';
import { describe, expect, test } from 'vitest';
import type { ConnectionState } from '../content/connection-state';
import { documentRules, type DocumentFacts } from './document-rules';

const connected = (readOnly = false, synced = true): ConnectionState => ({
  kind: 'connected',
  readOnly,
  synced,
  unsyncedChanges: 0,
});
const refused = (
  reason: Extract<ConnectionState, { kind: 'refused' }>['reason'],
): ConnectionState => ({ kind: 'refused', reason });

/** An editor's synced document, with nothing wrong. */
const FINE: DocumentFacts = {
  role: 'editor',
  trashed: false,
  allowCopies: true,
  notSaved: null,
  appOutdated: false,
  contentError: false,
  online: true,
  content: { loaded: true, connection: connected() },
  comments: { loaded: true, connection: connected() },
  saveFailed: false,
  copying: false,
};
type Patch = Partial<Omit<DocumentFacts, 'content' | 'comments'>> & {
  content?: Partial<DocumentFacts['content']>;
  comments?: Partial<DocumentFacts['comments']>;
};
const rules = ({ content, comments, ...patch }: Patch = {}) =>
  documentRules({
    ...FINE,
    ...patch,
    content: { ...FINE.content, ...content },
    comments: { ...FINE.comments, ...comments },
  });

describe('editing the content and the title', () => {
  test.each<[string, Patch, { content: boolean; title: boolean }]>([
    ['an editor', {}, { content: true, title: true }],
    ['the owner', { role: 'owner' }, { content: true, title: true }],
    ['a commenter', { role: 'commenter' }, { content: false, title: false }],
    ['a viewer', { role: 'viewer' }, { content: false, title: false }],
    ['no role', { role: null }, { content: false, title: false }],
    ['in Trash', { role: 'owner', trashed: true }, { content: false, title: false }],
    [
      'refused',
      { content: { connection: refused('forbidden') } },
      { content: false, title: false },
    ],
    ['read-only', { content: { connection: connected(true) } }, { content: false, title: false }],
    ['an outdated app', { appOutdated: true }, { content: false, title: true }],
    [
      'an outdated app answered read-only',
      { appOutdated: true, content: { connection: connected(true) } },
      { content: false, title: true },
    ],
    ['content it cannot read', { contentError: true }, { content: false, title: true }],
    [
      'content it cannot read, answered read-only',
      { contentError: true, content: { connection: connected(true) } },
      { content: false, title: false },
    ],
    ['a rejected create', { role: 'owner', notSaved: 'create' }, { content: true, title: true }],
    ['a failed save', { saveFailed: true }, { content: true, title: true }],
  ])('%s', (_name, patch, expected) => {
    const { contentEditable, titleEditable } = rules(patch);
    expect({ content: contentEditable, title: titleEditable }).toEqual(expected);
  });

  test.each(['waiting', 'paused', 'connecting', 'offline', 'unavailable'] as const)(
    'while %s the local role decides',
    (kind) => {
      expect(rules({ content: { connection: { kind } } }).contentEditable).toBe(true);
      expect(rules({ role: 'viewer', content: { connection: { kind } } }).contentEditable).toBe(
        false,
      );
    },
  );

  test.each(['paused', 'connecting', 'offline', 'unavailable'] as const)(
    'while %s an editor the server had made read-only stays locked',
    (kind) => {
      const { contentEditable, titleEditable, banners } = rules({
        content: { connection: { kind, wasReadOnly: true } },
      });
      expect({ contentEditable, titleEditable, banners }).toEqual({
        contentEditable: false,
        titleEditable: false,
        banners: ['viewer'],
      });
    },
  );

  test('an owner who restores from Trash offline can edit: theirs was about Trash', () => {
    const connection: ConnectionState = { kind: 'offline', wasReadOnly: true };
    const { contentEditable, titleEditable, writeComments } = rules({
      role: 'owner',
      content: { connection },
      comments: { connection },
    });
    expect([contentEditable, titleEditable, writeComments]).toEqual([true, true, true]);
  });
});

describe('writing comments', () => {
  test.each<[Role | null, boolean]>([
    ['owner', true],
    ['editor', true],
    ['commenter', true],
    ['viewer', false],
    [null, false],
  ])('as %s: %s', (role, may) => {
    expect(rules({ role }).writeComments).toBe(may);
  });

  test('not in Trash, nor before the comments have loaded', () => {
    expect(rules({ role: 'owner', trashed: true }).writeComments).toBe(false);
    expect(rules({ comments: { loaded: false } }).writeComments).toBe(false);
  });

  test("the server's answer about the comments decides, not the one about the content", () => {
    expect(rules({ comments: { connection: connected(true) } }).writeComments).toBe(false);
    expect(rules({ comments: { connection: refused('forbidden') } }).writeComments).toBe(false);
    expect(
      rules({ role: 'commenter', content: { connection: connected(true) } }).writeComments,
    ).toBe(true);
  });

  test('not once the server refused the document, though the comments only paused', () => {
    for (const reason of ['forbidden', 'not_found', 'trashed'] as const) {
      const { writeComments } = rules({
        content: { connection: refused(reason) },
        comments: { connection: { kind: 'paused' } },
      });
      expect(writeComments).toBe(false);
    }
  });

  test('a commenter made a viewer stays locked while offline', () => {
    const { writeComments } = rules({
      role: 'commenter',
      comments: { connection: { kind: 'offline', wasReadOnly: true } },
    });
    expect(writeComments).toBe(false);
  });

  test('an outdated app still may', () => {
    expect(rules({ appOutdated: true }).writeComments).toBe(true);
  });

  test.each(['waiting', 'paused', 'connecting', 'offline', 'unavailable'] as const)(
    'while %s the local role decides',
    (kind) => {
      expect(rules({ comments: { connection: { kind } } }).writeComments).toBe(true);
      expect(rules({ role: 'viewer', comments: { connection: { kind } } }).writeComments).toBe(
        false,
      );
    },
  );
});

describe('making a copy', () => {
  const HIDDEN = { kind: 'hidden' };
  const READY = { kind: 'ready' };
  const UPDATE = { kind: 'blocked', reason: 'Update the app to make a copy' };
  const ONLINE = { kind: 'blocked', reason: 'You need to be online to make a copy' };
  const OFF = { kind: 'blocked', reason: 'The owner has turned off copying' };

  test.each<[string, Patch, object]>([
    [
      'ready, for a viewer too',
      { role: 'viewer', content: { connection: connected(true) } },
      READY,
    ],
    ['hidden in Trash', { role: 'owner', trashed: true }, HIDDEN],
    ['hidden for a rejected create', { notSaved: 'create' }, HIDDEN],
    ['ready with other rejected changes', { notSaved: 'changes' }, READY],
    ['hidden until the content has loaded', { content: { loaded: false } }, HIDDEN],
    ['hidden once refused', { content: { connection: refused('forbidden') } }, HIDDEN],
    ['outdated app', { appOutdated: true }, UPDATE],
    ['content it cannot read', { contentError: true }, UPDATE],
    ['outdated before offline', { appOutdated: true, online: false }, UPDATE],
    ['offline', { online: false }, ONLINE],
    ['not connected', { content: { connection: { kind: 'connecting' } } }, ONLINE],
    ['connected, not synced', { content: { connection: connected(false, false) } }, ONLINE],
    ['offline before copies off', { online: false, allowCopies: false }, ONLINE],
    [
      'no session',
      { content: { connection: { kind: 'paused' } } },
      { kind: 'blocked', reason: 'Sign in again to make a copy' },
    ],
    ['copies off for a viewer', { role: 'viewer', allowCopies: false }, OFF],
    ['copies off for an editor', { allowCopies: false }, OFF],
    ['copies off, but the owner', { role: 'owner', allowCopies: false }, READY],
    ['copying', { copying: true }, { kind: 'busy' }],
  ])('%s', (_name, patch, expected) => {
    expect(rules(patch).copy).toEqual(expected);
  });
});

describe('exporting and printing', () => {
  test.each<[string, Patch, string]>([
    ['ready', {}, 'ready'],
    ['ready in Trash', { role: 'owner', trashed: true }, 'ready'],
    ['ready offline', { online: false, content: { connection: { kind: 'offline' } } }, 'ready'],
    ['ready for a rejected create', { notSaved: 'create' }, 'ready'],
    ['ready with copies off', { role: 'viewer', allowCopies: false }, 'ready'],
    ['hidden until loaded', { content: { loaded: false } }, 'hidden'],
    ['hidden once refused', { content: { connection: refused('not_found') } }, 'hidden'],
    ['blocked for an outdated app', { appOutdated: true }, 'blocked'],
    ['blocked for content it cannot read', { contentError: true }, 'blocked'],
  ])('%s', (_name, patch, kind) => {
    expect(rules(patch).export).toEqual({ kind });
  });
});

describe('the share dialog', () => {
  test.each<[string, Patch, 'share' | 'people' | null]>([
    ['the owner shares', { role: 'owner' }, 'share'],
    ['an editor sees people', {}, 'people'],
    ['a viewer sees people', { role: 'viewer' }, 'people'],
    ['nobody without a role', { role: null }, null],
    ['not in Trash', { role: 'owner', trashed: true }, null],
    ['not for a rejected create', { role: 'owner', notSaved: 'create' }, null],
    ['with other rejected changes', { role: 'owner', notSaved: 'changes' }, 'share'],
  ])('%s', (_name, patch, expected) => {
    expect(rules(patch).share).toBe(expected);
  });
});

describe('Trash', () => {
  test('only its owner may restore a trashed document', () => {
    expect(rules({ role: 'owner', trashed: true }).mayRestore).toBe(true);
    expect(rules({ role: 'editor', trashed: true }).mayRestore).toBe(false);
    expect(rules({ role: 'owner' }).mayRestore).toBe(false);
  });

  test.each<[string, Patch, boolean]>([
    ['refused as trashed', { content: { connection: refused('trashed') } }, true],
    ['refused otherwise', { content: { connection: refused('forbidden') } }, false],
    ['an owner made read-only', { role: 'owner', content: { connection: connected(true) } }, true],
    ['an editor made read-only', { content: { connection: connected(true) } }, false],
    [
      'an outdated owner made read-only',
      { role: 'owner', appOutdated: true, content: { connection: connected(true) } },
      false,
    ],
    [
      'an owner whose row is in Trash',
      { role: 'owner', trashed: true, content: { connection: connected(true) } },
      false,
    ],
  ])('this device is behind: %s', (_name, patch, behind) => {
    expect(rules(patch).behindOnTrash).toBe(behind);
  });
});

describe('the role on this device is behind the server', () => {
  const readOnly = { connection: connected(true) };
  test.each<[string, Patch, boolean]>([
    ['an editor', {}, false],
    ['an editor made read-only', { content: readOnly }, true],
    [
      'a commenter, whose content is always read-only',
      { role: 'commenter', content: readOnly },
      false,
    ],
    ['a commenter who may no longer comment', { role: 'commenter', comments: readOnly }, true],
    ['a viewer', { role: 'viewer', content: readOnly, comments: readOnly }, false],
    ['an owner, about Trash instead', { role: 'owner', content: readOnly }, false],
    ['an outdated editor', { appOutdated: true, content: readOnly }, false],
    [
      'an editor disconnected since',
      { content: { connection: { kind: 'offline', wasReadOnly: true } } },
      false,
    ],
  ])('%s', (_name, patch, behind) => {
    expect(rules(patch).behindOnRole).toBe(behind);
  });
});

test.each<[string, Patch, boolean]>([
  ['connected', {}, false],
  ['forbidden', { content: { connection: refused('forbidden') } }, true],
  ['not found', { content: { connection: refused('not_found') } }, true],
  ['in Trash, which has its own', { content: { connection: refused('trashed') } }, false],
])('access on this device is behind the server: %s', (_name, patch, behind) => {
  expect(rules(patch).behindOnAccess).toBe(behind);
});

describe('banners, in order', () => {
  const readOnly = { connection: connected(true) };
  test.each<[string, Patch, string[]]>([
    ['none for an editor', {}, []],
    ['a viewer', { role: 'viewer' }, ['viewer']],
    ['a commenter', { role: 'commenter' }, ['commenter']],
    ['an editor made read-only', { content: readOnly }, ['viewer']],
    ['an owner made read-only', { role: 'owner', content: readOnly }, []],
    ['outdated', { appOutdated: true, content: readOnly }, ['outdated']],
    ['content it cannot read', { contentError: true }, ['outdated']],
    ['no access', { content: { connection: refused('forbidden') } }, ['no-access']],
    ['not found', { content: { connection: refused('not_found') } }, ['no-access']],
    ['refused as trashed', { content: { connection: refused('trashed') } }, ['trashed']],
    ['a bad name', { role: 'viewer', content: { connection: refused('invalid_name') } }, []],
    ['a failed save online', { saveFailed: true }, ['not-saved-online']],
    [
      'a failed save, the socket down',
      { saveFailed: true, content: { connection: { kind: 'offline' } } },
      ['not-saved-offline'],
    ],
    [
      'a failed save, the device offline',
      { online: false, saveFailed: true },
      ['not-saved-offline'],
    ],
    ['a rejected create', { role: 'owner', notSaved: 'create' }, ['create-rejected']],
    [
      'everything',
      {
        role: 'owner',
        trashed: true,
        appOutdated: true,
        notSaved: 'changes',
        saveFailed: true,
      },
      ['not-saved-online', 'outdated', 'changes-rejected', 'trashed'],
    ],
  ])('%s', (_name, patch, banners) => {
    expect(rules(patch).banners).toEqual(banners);
  });
});
