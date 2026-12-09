import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useOnline } from './use-online';

afterEach(() => {
  vi.restoreAllMocks();
});

function Probe() {
  return <p>{String(useOnline())}</p>;
}

test('follows the online and offline events', () => {
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  render(<Probe />);
  expect(screen.getByText('true')).toBeTruthy();

  onLine.mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  expect(screen.getByText('false')).toBeTruthy();

  onLine.mockReturnValue(true);
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  expect(screen.getByText('true')).toBeTruthy();
});
