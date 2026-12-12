import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useKeyboardInset } from './use-keyboard-inset';

/** A stand-in visual viewport whose size the test sets, firing resize. */
function stubViewport(height: number, offsetTop = 0) {
  const target = new EventTarget();
  const viewport = Object.assign(target, { height, offsetTop });
  vi.stubGlobal('visualViewport', viewport);
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(700);
  return viewport;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('is the height the on-screen keyboard covers', () => {
  stubViewport(400);
  const { result } = renderHook(() => useKeyboardInset());
  expect(result.current).toBe(300);
});

test('follows the viewport as the keyboard closes', () => {
  const viewport = stubViewport(400);
  const { result } = renderHook(() => useKeyboardInset());
  act(() => {
    viewport.height = 700;
    viewport.dispatchEvent(new Event('resize'));
  });
  expect(result.current).toBe(0);
});

test('counts a scrolled viewport', () => {
  const viewport = stubViewport(400);
  const { result } = renderHook(() => useKeyboardInset());
  act(() => {
    viewport.offsetTop = 100;
    viewport.dispatchEvent(new Event('scroll'));
  });
  expect(result.current).toBe(200);
});

test('is 0 without a visual viewport', () => {
  vi.stubGlobal('visualViewport', undefined);
  const { result } = renderHook(() => useKeyboardInset());
  expect(result.current).toBe(0);
});
