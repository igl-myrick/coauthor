import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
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

describe('the phone sheet', () => {
  const panel = () => document.querySelector<HTMLElement>('.toolbar-popover');
  const backdrop = () => {
    const element = document.querySelector<HTMLElement>('.menu-backdrop');
    if (element === null) throw new Error('no backdrop');
    return element;
  };

  function renderSheet(returnFocus?: () => void) {
    const anchorRef = createRef<HTMLButtonElement>();
    const onDismiss = vi.fn();
    render(
      <>
        <button ref={anchorRef} type="button">
          Anchor
        </button>
        <ToolbarPopover
          anchorRef={anchorRef}
          label="Link"
          onDismiss={onDismiss}
          {...(returnFocus === undefined ? {} : { returnFocus })}
        >
          <input type="color" aria-label="Custom color" />
        </ToolbarPopover>
      </>,
    );
    return onDismiss;
  }

  /** The events of one tap, in the browser's order. */
  const tap = (element: HTMLElement) => {
    fireEvent.pointerDown(element);
    // As the browser does, a press that isn't prevented takes focus.
    if (fireEvent.mouseDown(element)) (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(element);
  };

  beforeEach(() => {
    installMatchMedia(false, 375);
  });

  test('a tap outside lands on its backdrop, which dismisses it and focuses the anchor', () => {
    const onDismiss = renderSheet();

    // Not at the press: the rest of the tap would then go to what is underneath.
    fireEvent.pointerDown(backdrop());
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(backdrop());

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Anchor' }));
  });

  test('a tap on the backdrop sends focus where returnFocus says', () => {
    const returnFocus = vi.fn();
    renderSheet(returnFocus);
    tap(backdrop());
    expect(returnFocus).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Anchor' }));
  });

  test("the tap that closes the browser's color picker keeps the sheet; the next dismisses it", () => {
    const onDismiss = renderSheet();
    screen.getByLabelText('Custom color').focus();

    tap(backdrop());
    expect(onDismiss).not.toHaveBeenCalled();
    tap(backdrop());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  describe('with the Popover API', () => {
    // jsdom has none; this stands in for the browser's.
    const showPopover = vi.fn<(this: HTMLElement) => void>();
    beforeEach(() => {
      showPopover.mockClear();
      Object.defineProperty(HTMLElement.prototype, 'showPopover', {
        configurable: true,
        value: showPopover,
      });
      const matches = Reflect.get(Element.prototype, 'matches') as (selector: string) => boolean;
      vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
        this: Element,
        selector: string,
      ) {
        return selector === ':popover-open'
          ? showPopover.mock.contexts.includes(this as HTMLElement)
          : matches.call(this, selector);
      });
    });
    afterEach(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    });

    test('opens in the top layer, over its backdrop', () => {
      renderSheet();
      expect(panel()?.dataset.variant).toBe('sheet');
      expect(showPopover.mock.contexts).toEqual([backdrop(), panel()]);
    });
  });
});

test('off phones its backdrop is hidden, so one click outside both dismisses and lands', () => {
  renderAt(100);
  expect(document.querySelector<HTMLElement>('.menu-backdrop')?.hidden).toBe(true);
});

describe('Tab out', () => {
  function renderPanel() {
    const anchorRef = createRef<HTMLButtonElement>();
    const onDismiss = vi.fn();
    render(
      <>
        <button ref={anchorRef} type="button">
          Anchor
        </button>
        <ToolbarPopover anchorRef={anchorRef} label="Link" onDismiss={onDismiss}>
          <input aria-label="Inside" />
          <button type="button">Last</button>
        </ToolbarPopover>
        <button type="button">After</button>
      </>,
    );
    return { onDismiss };
  }

  test('focus leaving the panel for the page closes it, and focus goes on', () => {
    const { onDismiss } = renderPanel();
    const after = screen.getByRole('button', { name: 'After' });
    fireEvent.focusOut(screen.getByRole('button', { name: 'Last' }), { relatedTarget: after });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Anchor' }));
  });

  test('focus moving inside the panel keeps it open', () => {
    const { onDismiss } = renderPanel();
    fireEvent.focusOut(screen.getByRole('textbox', { name: 'Inside' }), {
      relatedTarget: screen.getByRole('button', { name: 'Last' }),
    });
    expect(onDismiss).not.toHaveBeenCalled();
  });

  test('focus going to the browser color picker, or out of the window, keeps it open', () => {
    const { onDismiss } = renderPanel();
    fireEvent.focusOut(screen.getByRole('textbox', { name: 'Inside' }), { relatedTarget: null });
    expect(onDismiss).not.toHaveBeenCalled();
  });

  test('at phone width, Tab out of a sheet closes it', () => {
    installMatchMedia(false, 375);
    const { onDismiss } = renderPanel();
    fireEvent.focusOut(screen.getByRole('button', { name: 'Last' }), {
      relatedTarget: screen.getByRole('button', { name: 'After' }),
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    installMatchMedia(false, 1280);
  });
});
