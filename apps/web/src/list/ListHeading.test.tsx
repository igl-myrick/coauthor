import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { ListHeading } from './ListHeading';

function Harness({ onQuery }: { onQuery: (query: string) => void }) {
  const [query, setQuery] = useState('');
  return (
    <ListHeading
      title="All documents"
      searchLabel="Search documents"
      query={query}
      onQueryChange={(next) => {
        onQuery(next);
        setQuery(next);
      }}
      action={<button type="button">Action</button>}
    />
  );
}

test('has the heading and a search landmark', () => {
  render(<Harness onQuery={vi.fn()} />);
  expect(screen.getByRole('heading', { level: 1, name: 'All documents' })).toBeTruthy();
  const search = screen.getByRole('search');
  expect(within(search).getByRole('searchbox', { name: 'Search documents' })).toBeTruthy();
});

test('typing reports the query', () => {
  const onQuery = vi.fn();
  render(<Harness onQuery={onQuery} />);
  const box = screen.getByRole('searchbox', { name: 'Search documents' });
  fireEvent.change(box, { target: { value: 'p' } });
  fireEvent.change(box, { target: { value: 'pl' } });
  expect(onQuery.mock.calls).toEqual([['p'], ['pl']]);
  expect((box as HTMLInputElement).value).toBe('pl');
});

test('submitting search keeps the page', () => {
  render(<Harness onQuery={vi.fn()} />);
  const box = screen.getByRole('searchbox', { name: 'Search documents' });
  fireEvent.change(box, { target: { value: 'plan' } });
  // `fireEvent` returns false when a handler prevented the default.
  expect(fireEvent.submit(screen.getByRole('search'))).toBe(false);
  expect((box as HTMLInputElement).value).toBe('plan');
});

test('the action shows on wide screens too', () => {
  render(<Harness onQuery={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Action' })).toBeTruthy();
});

test('on phones search is behind an icon', () => {
  installMatchMedia(false, 375);
  render(<Harness onQuery={vi.fn()} />);
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.getByRole('button', { name: 'Action' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Search documents' }));

  const box = screen.getByRole('searchbox', { name: 'Search documents' });
  expect(document.activeElement).toBe(box);
});

test('closing search on a phone clears it', () => {
  installMatchMedia(false, 375);
  const onQuery = vi.fn();
  render(<Harness onQuery={onQuery} />);
  fireEvent.click(screen.getByRole('button', { name: 'Search documents' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'plan' } });

  fireEvent.click(screen.getByRole('button', { name: 'Close search' }));

  expect(onQuery).toHaveBeenLastCalledWith('');
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search documents' }));
});

test('Escape closes search on a phone', () => {
  installMatchMedia(false, 375);
  const onQuery = vi.fn();
  render(<Harness onQuery={onQuery} />);
  fireEvent.click(screen.getByRole('button', { name: 'Search documents' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'plan' } });

  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });

  expect(onQuery).toHaveBeenLastCalledWith('');
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search documents' }));
});

test('widening the window keeps the search field', () => {
  const media = installMatchMedia(false, 375);
  render(<Harness onQuery={vi.fn()} />);
  act(() => {
    media.setWidth(1280);
  });
  expect(screen.getByRole('searchbox', { name: 'Search documents' })).toBeTruthy();
});

test('the heading stays for screen readers while phone search is open', () => {
  installMatchMedia(false, 375);
  render(<Harness onQuery={vi.fn()} />);
  const heading = () => screen.getByRole('heading', { level: 1, name: 'All documents' });
  expect(heading().classList.contains('sr-only')).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Search documents' }));
  expect(heading().classList.contains('sr-only')).toBe(true);
});

test('the heading can take focus from code', () => {
  render(<Harness onQuery={vi.fn()} />);
  const heading = screen.getByRole('heading', { level: 1 });
  heading.focus();
  expect(document.activeElement).toBe(heading);
});
