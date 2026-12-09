import { PRESET_COLORS } from '@coauthor/editor';
import { uuidv7 } from '@coauthor/shared';
import { fireEvent, render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { Avatar } from './Avatar';
import { avatarColor, initials } from './avatar-color';

const person = (displayName: string, avatarUrl: string | null = null) => ({
  id: uuidv7(),
  displayName,
  avatarUrl,
});

test('shows the picture without a referrer', () => {
  const { container } = render(
    <Avatar person={person('Ana', 'https://a.example/ana.png')} size="small" />,
  );
  const img = container.querySelector('img');
  expect(img?.getAttribute('src')).toBe('https://a.example/ana.png');
  expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(img?.getAttribute('alt')).toBe('');
});

test('shows initials without a picture', () => {
  const { container } = render(<Avatar person={person('Ana María López')} size="medium" />);
  expect(container.textContent).toBe('AL');
  expect(initials('cher')).toBe('C');
  expect(initials('  ')).toBe('');
  expect(initials('émile zola')).toBe('ÉZ');
});

test('falls back to initials when the picture fails', () => {
  const { container } = render(
    <Avatar person={person('Ben Ode', 'https://a.example/x.png')} size="small" />,
  );
  const img = container.querySelector('img');
  if (img === null) throw new Error('no img');
  fireEvent.error(img);
  expect(container.querySelector('img')).toBeNull();
  expect(container.textContent).toBe('BO');
});

test('the same person gets the same color', () => {
  const id = uuidv7();
  expect(avatarColor(id)).toBe(avatarColor(id));
  expect(PRESET_COLORS).toContain(avatarColor(id));
  const colors = new Set(Array.from({ length: 64 }, () => avatarColor(uuidv7())));
  expect(colors.size).toBeGreaterThanOrEqual(4);

  const p = person('Cara');
  const { container } = render(<Avatar person={p} size="small" />);
  expect(container.querySelector(`[data-color="${avatarColor(p.id)}"]`)).not.toBeNull();
});

test('an unknown user shows the neutral icon', () => {
  const { container } = render(<Avatar person={null} size="small" />);
  const root = container.firstElementChild;
  expect(root?.hasAttribute('data-unknown')).toBe(true);
  expect(root?.getAttribute('aria-hidden')).toBe('true');
  expect(container.querySelector('img')).toBeNull();
  expect(container.textContent).toBe('');
});
