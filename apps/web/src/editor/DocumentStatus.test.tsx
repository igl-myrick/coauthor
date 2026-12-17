import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ConnectionState } from '../content/connection-state';
import { DocumentStatus, statusFor } from './DocumentStatus';

const SAVED = 'Saved';
const SYNCING = 'Syncing…';
const OFFLINE = 'Offline · changes saved on this device';
const NOT_SYNCING = 'Not syncing · changes saved on this device';
const UNREACHABLE = "Can't reach the server · changes saved on this device";

function connected(readOnly: boolean, synced: boolean, unsyncedChanges: number): ConnectionState {
  return { kind: 'connected', readOnly, synced, unsyncedChanges };
}

/** A document whose two docs stand the same. */
const both = (state: ConnectionState) => ({ content: state, comments: state });

afterEach(() => {
  vi.restoreAllMocks();
});

test.each([
  {
    name: 'read-write, synced, nothing pending',
    state: connected(false, true, 0),
    online: true,
    text: SAVED,
    tone: 'success',
  },
  {
    name: 'read-only, synced',
    state: connected(true, true, 0),
    online: true,
    text: 'Up to date',
    tone: 'success',
  },
  {
    name: 'read-only, synced, with refused local edits',
    state: connected(true, true, 3),
    online: true,
    text: 'Up to date',
    tone: 'success',
  },
  {
    name: 'read-write, not yet synced',
    state: connected(false, false, 0),
    online: true,
    text: SYNCING,
    tone: 'syncing',
  },
  {
    name: 'read-write, with unsynced changes',
    state: connected(false, true, 2),
    online: true,
    text: SYNCING,
    tone: 'syncing',
  },
  {
    name: 'read-only, not yet synced',
    state: connected(true, false, 0),
    online: true,
    text: SYNCING,
    tone: 'syncing',
  },
  {
    name: 'connecting',
    state: { kind: 'connecting' },
    online: true,
    text: SYNCING,
    tone: 'syncing',
  },
  {
    name: 'waiting, online',
    state: { kind: 'waiting' },
    online: true,
    text: SYNCING,
    tone: 'syncing',
  },
  {
    name: 'waiting, offline',
    state: { kind: 'waiting' },
    online: false,
    text: OFFLINE,
    tone: 'warning',
  },
  { name: 'offline', state: { kind: 'offline' }, online: true, text: OFFLINE, tone: 'warning' },
  { name: 'paused', state: { kind: 'paused' }, online: true, text: NOT_SYNCING, tone: 'warning' },
  {
    name: 'unavailable',
    state: { kind: 'unavailable' },
    online: true,
    text: UNREACHABLE,
    tone: 'warning',
  },
  {
    name: 'refused invalid_name',
    state: { kind: 'refused', reason: 'invalid_name' },
    online: true,
    text: UNREACHABLE,
    tone: 'warning',
  },
] as const)('statusFor: $name → "$text"', ({ state, online, text, tone }) => {
  expect(statusFor(both(state), online)).toEqual({ text, tone });
});

test.each(['forbidden', 'not_found', 'trashed'] as const)(
  'statusFor: refused %s says nothing (the banner says it)',
  (reason) => {
    expect(statusFor(both({ kind: 'refused', reason }), true)).toBeNull();
  },
);

const IN = connected(false, true, 0);
const READ_ONLY_IN = connected(true, true, 0);

test.each<[string, ConnectionState, ConnectionState | null, string | null]>([
  ['content syncing, comments saved', connected(false, true, 1), IN, SYNCING],
  ['content saved, comments unsent', IN, connected(false, true, 1), SYNCING],
  ["a commenter's, with a comment unsent", READ_ONLY_IN, connected(false, true, 1), SYNCING],
  ["a commenter's, both in", READ_ONLY_IN, IN, SAVED],
  ["a viewer's, both in", READ_ONLY_IN, READ_ONLY_IN, 'Up to date'],
  ['content saved, comments read-only', IN, READ_ONLY_IN, SAVED],
  ['content saved, comments offline', IN, { kind: 'offline' }, OFFLINE],
  ['content offline, comments paused', { kind: 'offline' }, { kind: 'paused' }, OFFLINE],
  ['content saved, comments unavailable', IN, { kind: 'unavailable' }, UNREACHABLE],
  ['content saved, comments refused', IN, { kind: 'refused', reason: 'forbidden' }, SAVED],
  ['content saved, comments not loaded', IN, null, SAVED],
  ['content refused, comments saved', { kind: 'refused', reason: 'forbidden' }, IN, null],
])('statusFor: %s', (_, content, comments, text) => {
  expect(statusFor({ content, comments }, true)?.text ?? null).toBe(text);
});

function line(): HTMLElement {
  return screen.getByRole('status');
}

test('the line names the state in words, with the tone for its icon', () => {
  render(<DocumentStatus connections={both(connected(false, true, 0))} loaded />);
  expect(line().textContent).toContain(SAVED);
  expect(line().getAttribute('data-tone')).toBe('success');
});

test('waiting reads the browser being offline', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  render(<DocumentStatus connections={both({ kind: 'waiting' })} loaded />);
  expect(line().textContent).toContain(OFFLINE);

  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() => {
    expect(line().textContent).toContain(SYNCING);
  });
});

test('unsynced changes show "Syncing…" only after they have lasted a second', async () => {
  const { rerender } = render(
    <DocumentStatus connections={both(connected(false, true, 0))} loaded />,
  );
  rerender(<DocumentStatus connections={both(connected(false, true, 1))} loaded />);

  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(line().textContent).toContain(SAVED);
  await waitFor(
    () => {
      expect(line().textContent).toContain(SYNCING);
    },
    { timeout: 1500 },
  );
});

test('changes that sync within a second never show "Syncing…"', async () => {
  const { rerender } = render(
    <DocumentStatus connections={both(connected(false, true, 0))} loaded />,
  );
  rerender(<DocumentStatus connections={both(connected(false, true, 1))} loaded />);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(line().textContent).toContain(SAVED);
  rerender(<DocumentStatus connections={both(connected(false, true, 0))} loaded />);

  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(line().textContent).toContain(SAVED);
});

test('a first state that is syncing shows at once', () => {
  render(<DocumentStatus connections={both({ kind: 'connecting' })} loaded />);
  expect(line().textContent).toContain(SYNCING);
});

test('nothing shows for a refusal the banner explains, or while content loads', () => {
  const { rerender } = render(
    <DocumentStatus connections={both({ kind: 'refused', reason: 'trashed' })} loaded />,
  );
  expect(line().childNodes).toHaveLength(0);
  rerender(<DocumentStatus connections={both(connected(false, true, 0))} loaded={false} />);
  expect(line().childNodes).toHaveLength(0);
});

test('on phones the icon is a button that shows the words', () => {
  render(<DocumentStatus connections={both({ kind: 'paused' })} loaded />);
  const toggle = screen.getByRole('button', { name: 'Sync status' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(line().getAttribute('data-expanded')).toBe('false');

  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(line().getAttribute('data-expanded')).toBe('true');
  // The words stay in the status element for screen readers either way.
  expect(line().textContent).toContain(NOT_SYNCING);
});

test.each([
  [{ kind: 'offline' }, true, 'Offline'],
  [{ kind: 'paused' }, true, 'Not syncing'],
  [{ kind: 'unavailable' }, true, "Can't reach the server"],
  [{ kind: 'waiting' }, false, 'Offline'],
  [{ kind: 'connecting' }, true, 'Syncing…'],
] as const)('statusFor after a failed save on this device: %o → "%s"', (state, online, text) => {
  const status = statusFor(both(state), online, false);
  expect(status?.text).toBe(text);
  // The same object each time, so the shown status doesn't re-render forever.
  expect(statusFor(both(state), online, false)).toBe(status);
});

test.each([true, false])('statusFor: a rejected create is never syncing (online: %s)', (online) => {
  expect(statusFor(both({ kind: 'waiting' }), online, true, true)).toEqual({
    text: NOT_SYNCING,
    tone: 'warning',
  });
  // Nor does it claim a save that failed.
  expect(statusFor(both({ kind: 'waiting' }), online, false, true)?.text).toBe('Not syncing');
});
