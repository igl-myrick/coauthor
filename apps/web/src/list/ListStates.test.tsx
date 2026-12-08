import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ListEmpty } from './ListEmpty';
import { ListSkeleton } from './ListSkeleton';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('the skeleton waits 300 ms', () => {
  const { container } = render(<ListSkeleton />);

  act(() => {
    vi.advanceTimersByTime(299);
  });
  expect(container.childElementCount).toBe(0);

  act(() => {
    vi.advanceTimersByTime(1);
  });
  const skeleton = container.firstElementChild;
  expect(skeleton?.getAttribute('aria-hidden')).toBe('true');
  expect(skeleton?.querySelectorAll('.list-skeleton-row')).toHaveLength(5);
});

test('the empty state shows its heading, line and action', () => {
  render(
    <ListEmpty
      heading="Start your first document"
      line="A line."
      action={<button type="button">New document</button>}
    />,
  );
  expect(screen.getByRole('heading', { level: 2, name: 'Start your first document' })).toBeTruthy();
  expect(screen.getByText('A line.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'New document' })).toBeTruthy();
});
