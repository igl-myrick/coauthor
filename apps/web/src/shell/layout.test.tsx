import { act, render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { useLayout } from './layout';

function ShowLayout() {
  return <p>{useLayout()}</p>;
}

test('375 px is phone, 900 px is tablet, 1280 px is desktop', () => {
  for (const [width, layout] of [
    [375, 'phone'],
    [900, 'tablet'],
    [1280, 'desktop'],
  ] as const) {
    installMatchMedia(false, width);
    const { unmount } = render(<ShowLayout />);
    expect(screen.getByText(layout)).toBeDefined();
    unmount();
  }
});

test('the breakpoints sit at 768 and 1100 px', () => {
  for (const [width, layout] of [
    [767, 'phone'],
    [768, 'tablet'],
    [1099, 'tablet'],
    [1100, 'desktop'],
  ] as const) {
    installMatchMedia(false, width);
    const { unmount } = render(<ShowLayout />);
    expect(screen.getByText(layout)).toBeDefined();
    unmount();
  }
});

test('follows the window as it is resized', () => {
  const media = installMatchMedia(false, 1280);
  render(<ShowLayout />);
  expect(screen.getByText('desktop')).toBeDefined();

  act(() => {
    media.setWidth(375);
  });

  expect(screen.getByText('phone')).toBeDefined();
});
