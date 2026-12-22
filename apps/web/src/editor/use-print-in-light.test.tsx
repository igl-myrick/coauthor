import { renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { usePrintInLight } from './use-print-in-light';

afterEach(() => {
  document.documentElement.dataset.theme = 'coauthor-dark';
});

test('prints in the light theme, then puts the theme back', () => {
  document.documentElement.dataset.theme = 'coauthor-dark';
  renderHook(() => {
    usePrintInLight();
  });
  window.dispatchEvent(new Event('beforeprint'));
  expect(document.documentElement.dataset.theme).toBe('coauthor-light');
  window.dispatchEvent(new Event('afterprint'));
  expect(document.documentElement.dataset.theme).toBe('coauthor-dark');
});

test('stops once the document closes', () => {
  document.documentElement.dataset.theme = 'coauthor-dark';
  const { unmount } = renderHook(() => {
    usePrintInLight();
  });
  unmount();
  window.dispatchEvent(new Event('beforeprint'));
  expect(document.documentElement.dataset.theme).toBe('coauthor-dark');
});
