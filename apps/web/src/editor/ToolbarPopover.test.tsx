import { render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ToolbarPopover } from './ToolbarPopover';

afterEach(() => {
  vi.restoreAllMocks();
});

function renderAt(left: number) {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
  const anchorRef = createRef<HTMLButtonElement>();
  const { rerender } = render(<button ref={anchorRef} type="button" />);
  if (anchorRef.current === null) throw new Error('no anchor');
  vi.spyOn(anchorRef.current, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({ x: left, y: 60, width: 44, height: 44 }),
  );
  rerender(
    <>
      <button ref={anchorRef} type="button" />
      <ToolbarPopover anchorRef={anchorRef} label="Link" onDismiss={vi.fn()}>
        <p>Inside</p>
      </ToolbarPopover>
    </>,
  );
  return document.querySelector<HTMLElement>('.toolbar-popover');
}

test('opens under its anchor, at its start edge', () => {
  const panel = renderAt(100);
  expect(panel?.style.getPropertyValue('--popover-left')).toBe('100px');
  expect(panel?.style.getPropertyValue('--popover-top')).toBe('104px');
});

test('stays inside the window near the right edge', () => {
  // 800 − 300 − 8 px margin.
  expect(renderAt(700)?.style.getPropertyValue('--popover-left')).toBe('492px');
});
