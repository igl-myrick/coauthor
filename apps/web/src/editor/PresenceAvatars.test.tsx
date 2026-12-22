import type { Uuid } from '@coauthor/shared';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import type { AvatarPerson } from '../people/Avatar';
import { fakePresence } from '@coauthor/editor/testing';
import { installMatchMedia } from '../test/match-media';
import { PresenceAvatars } from './PresenceAvatars';

const ME = '0190a000-0000-7000-8000-000000000001';
const BO = '0190a000-0000-7000-8000-00000000000b';
const CY = '0190a000-0000-7000-8000-00000000000c';
const STRANGER = '0190a000-0000-7000-8000-00000000000f';

const person = (id: Uuid, displayName: string): AvatarPerson => ({
  id,
  displayName,
  avatarUrl: null,
});
const people = new Map<Uuid, AvatarPerson | null>([
  [ME, person(ME, 'Me')],
  [BO, person(BO, 'Bo')],
  [CY, person(CY, 'Cy')],
]);

const state = (userId?: string) =>
  userId === undefined ? { cursor: null } : { user: { id: userId }, cursor: null };

let media: ReturnType<typeof installMatchMedia>;
beforeEach(() => {
  media = installMatchMedia(false, 1280);
});

function renderAvatars() {
  const presence = fakePresence();
  const view = render(<PresenceAvatars presence={presence} ownUserId={ME} people={people} />);
  const put = (entries: [number, Record<string, unknown>][]) => {
    act(() => {
      presence.put(new Map(entries));
    });
  };
  return { ...view, presence, put };
}

const hereNow = () => screen.queryByRole('img', { name: /^Here now/ })?.getAttribute('aria-label');

test('omits every state of this user', () => {
  const { put, container } = renderAvatars();
  put([
    [2, state(ME)],
    [3, state(ME)],
  ]);
  expect(container.innerHTML).toBe('');
});

test('dedupes by user', () => {
  const { put } = renderAvatars();
  put([
    [2, state(BO)],
    [3, state(BO)],
  ]);
  expect(hereNow()).toBe('Here now: Bo');
});

test('keeps arrival order', () => {
  const { put } = renderAvatars();
  put([[2, state(BO)]]);
  put([
    [3, state(CY)],
    [2, state(BO)],
  ]);
  put([
    [4, state(BO)],
    [3, state(CY)],
  ]);
  expect(hereNow()).toBe('Here now: Bo and Cy');
});

test('shows Unknown user for someone this device has no profile for', () => {
  const { put } = renderAvatars();
  put([[2, state(STRANGER)]]);
  expect(hereNow()).toBe('Here now: Unknown user');
});

test('ignores states without user.id', () => {
  const { put, container } = renderAvatars();
  put([[2, state()]]);
  expect(container.innerHTML).toBe('');
});

test('renders nothing while not live', () => {
  const { put, presence, container } = renderAvatars();
  put([[2, state(BO)]]);
  act(() => {
    presence.setLive(false);
  });
  expect(container.innerHTML).toBe('');
});

test('collapses to one avatar and a count on phones', () => {
  media.setWidth(375);
  const { put, container } = renderAvatars();
  put([
    [2, state(BO)],
    [3, state(CY)],
  ]);
  expect(container.querySelectorAll('.avatar')).toHaveLength(1);
  expect(container.textContent).toContain('+1');
  expect(hereNow()).toBe('Here now: Bo and Cy');
});
