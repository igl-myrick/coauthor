import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { CopyAvailability } from './copy-availability';
import { DocumentMenu } from './DocumentMenu';

function renderMenu(availability: CopyAvailability, onCopy = vi.fn()) {
  render(<DocumentMenu title="Plan" availability={availability} onCopy={onCopy} />);
  return onCopy;
}

const open = () => {
  fireEvent.click(screen.getByRole('button', { name: 'More actions for "Plan"' }));
};

test('Make a copy copies', () => {
  const onCopy = renderMenu({ kind: 'ready' });
  open();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Make a copy' }));
  expect(onCopy).toHaveBeenCalledTimes(1);
});

test('an untitled document is named so', () => {
  render(<DocumentMenu title="" availability={{ kind: 'ready' }} onCopy={vi.fn()} />);
  expect(
    screen.getByRole('button', { name: 'More actions for "Untitled document"' }),
  ).toBeDefined();
});

test('a blocked copy is disabled, with the reason as its description', () => {
  const onCopy = renderMenu({ kind: 'blocked', reason: 'The owner has turned off copying' });
  open();
  const item = screen.getByRole('menuitem', { name: 'Make a copy' });
  expect(item.getAttribute('aria-disabled')).toBe('true');
  const describedBy = item.getAttribute('aria-describedby');
  expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
    'The owner has turned off copying',
  );
  fireEvent.click(item);
  expect(onCopy).not.toHaveBeenCalled();
});

test('while copying, the item says so and is disabled', () => {
  renderMenu({ kind: 'busy' });
  open();
  expect(
    screen.getByRole('menuitem', { name: 'Making a copy…' }).getAttribute('aria-disabled'),
  ).toBe('true');
});

test('hidden: no menu at all', () => {
  renderMenu({ kind: 'hidden' });
  expect(screen.queryByRole('button', { name: 'More actions for "Plan"' })).toBeNull();
});
