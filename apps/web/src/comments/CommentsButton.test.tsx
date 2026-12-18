import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { CommentsButton } from './CommentsButton';

test('the button shows the number of open threads', () => {
  const onToggle = vi.fn();
  const { rerender } = render(<CommentsButton count={3} open={false} onToggle={onToggle} />);
  const button = screen.getByRole('button', { name: 'Comments, 3 open' });
  expect(button.textContent).toBe('3');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(button);
  expect(onToggle).toHaveBeenCalled();
  rerender(<CommentsButton count={0} open onToggle={onToggle} />);
  const none = screen.getByRole('button', { name: 'Comments, 0 open' });
  expect(none.textContent).toBe('');
  expect(none.getAttribute('aria-expanded')).toBe('true');
});
