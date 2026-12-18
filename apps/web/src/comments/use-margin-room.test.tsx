import { act, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { MARGIN_MIN_WIDTH, useMarginRoom } from './use-margin-room';

afterEach(() => {
  vi.unstubAllGlobals();
});

function Probe() {
  const area = useRef<HTMLDivElement>(null);
  const room = useMarginRoom(area);
  return (
    <div ref={area} data-testid="area">
      {room ? 'margin' : 'panel'}
    </div>
  );
}

test('the margin room follows the page area, not the window', () => {
  let resized: () => void = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  window.innerWidth = 1600;
  render(<Probe />);
  expect(screen.getByTestId('area').textContent).toBe('panel');
  width.mockReturnValue(MARGIN_MIN_WIDTH);
  act(() => {
    resized();
  });
  expect(screen.getByTestId('area').textContent).toBe('margin');
  width.mockReturnValue(MARGIN_MIN_WIDTH - 1);
  act(() => {
    resized();
  });
  expect(screen.getByTestId('area').textContent).toBe('panel');
  width.mockRestore();
});

test('there is no answer until the page area is measured', () => {
  const seen: (boolean | null)[] = [];
  function Watch() {
    const area = useRef<HTMLDivElement>(null);
    seen.push(useMarginRoom(area));
    return <div ref={area} />;
  }
  render(<Watch />);
  expect(seen[0]).toBeNull();
  expect(seen.at(-1)).toBe(false);
});
