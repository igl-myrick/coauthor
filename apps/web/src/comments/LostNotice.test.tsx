import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { LostNotice } from './LostNotice';

test('says how many threads moved to Lost, with Undo', () => {
  const undo = vi.fn();
  const { rerender } = render(<LostNotice notice={{ count: 1, undo }} />);
  const status = screen.getByRole('status');
  expect(status.textContent).toBe('Thread moved to Lost.Undo');
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(undo).toHaveBeenCalled();
  rerender(<LostNotice notice={{ count: 3, undo }} />);
  expect(screen.getByRole('status').textContent).toBe('3 threads moved to Lost.Undo');
});

test('the status is there before anything is said in it, and nothing takes focus', () => {
  const outside = document.createElement('button');
  document.body.append(outside);
  act(() => {
    outside.focus();
  });
  const { rerender } = render(<LostNotice notice={null} />);
  const status = screen.getByRole('status');
  expect(status.textContent).toBe('');
  rerender(<LostNotice notice={{ count: 1, undo: () => undefined }} />);
  expect(screen.getByRole('status')).toBe(status);
  expect(document.activeElement).toBe(outside);
  outside.remove();
});
