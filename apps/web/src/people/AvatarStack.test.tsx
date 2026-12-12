import { uuidv7 } from '@coauthor/shared';
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { AvatarStack, stackLabel } from './AvatarStack';

const named = (displayName: string) => {
  const id = uuidv7();
  return { id, person: { id, displayName, avatarUrl: null } };
};

test('shows three and a count', () => {
  const { container } = render(
    <AvatarStack people={['Ana', 'Ben', 'Cara', 'Dev', 'Eli'].map(named)} />,
  );
  expect(container.querySelectorAll('.avatar')).toHaveLength(3);
  expect(container.textContent).toContain('+2');
});

test('labels the whole stack', () => {
  expect(stackLabel(['Ana'])).toBe('Collaborators: Ana');
  expect(stackLabel(['Ana', 'Ben'])).toBe('Collaborators: Ana and Ben');
  expect(stackLabel(['Ana', 'Ben', 'Cara'])).toBe('Collaborators: Ana, Ben and Cara');
  expect(stackLabel(['Ana', 'Ben', 'Cara', 'Dev'])).toBe('Collaborators: Ana, Ben and 2 others');

  const unknownId = uuidv7();
  render(<AvatarStack people={[named('Ana'), { id: unknownId, person: null }]} />);
  expect(screen.getByRole('img', { name: 'Collaborators: Ana and Unknown user' })).toBeTruthy();
});

test('renders nothing without people', () => {
  const { container } = render(<AvatarStack people={[]} />);
  expect(container.innerHTML).toBe('');
});

test('takes another label and fewer avatars', () => {
  expect(stackLabel(['Ana', 'Ben'], 'Here now')).toBe('Here now: Ana and Ben');
  const { container } = render(
    <AvatarStack people={['Ana', 'Ben', 'Cara'].map(named)} label="Here now" shown={1} />,
  );
  expect(container.querySelectorAll('.avatar')).toHaveLength(1);
  expect(container.textContent).toContain('+2');
  expect(screen.getByRole('img', { name: 'Here now: Ana, Ben and Cara' })).toBeTruthy();
});
