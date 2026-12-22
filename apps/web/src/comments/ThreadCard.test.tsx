import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { device, THREE_LINES, type Device } from '@coauthor/editor/testing';
import { ThreadCard } from './ThreadCard';

const devices: Device[] = [];
const restores: (() => void)[] = [];

beforeAll(() => {
  // jsdom lays nothing out: ProseMirror measures ranges for coordinates.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const opened of devices.splice(0)) {
    opened.editor.view.dom.parentElement?.remove();
    opened.destroy();
  }
});

type Box = { top: number; bottom: number; left: number };

/**
 * An editor in the page, its text and the card's parent both at (100, 50) and 640 wide, with
 * `brave` where `text` says and the card `width` by `height`.
 */
function setup({
  text = { top: 300, bottom: 320, left: 120 },
  width = 300,
  height = 200,
  holdsText = false,
}: { text?: Box; width?: number; height?: number; holdsText?: boolean } = {}) {
  const on = device({ content: THREE_LINES });
  devices.push(on);
  const page = on.editor.view.dom.parentElement;
  if (page === null) throw new Error('no page');
  document.body.append(page);
  const box = new DOMRect(100, 50, 640, 1000);
  vi.spyOn(on.editor.view.dom, 'getBoundingClientRect').mockReturnValue(box);
  const rect = vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockReturnValue(box);
  restores.push(() => {
    rect.mockRestore();
  });
  const where = { ...text };
  vi.spyOn(on.editor.view, 'coordsAtPos').mockImplementation(() => ({
    top: where.top,
    bottom: where.bottom,
    left: where.left,
    right: where.left,
  }));
  const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => height,
  });
  restores.push(() => {
    if (offsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth);
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight);
  });
  const onClose = vi.fn();
  render(
    <>
      <button type="button">Elsewhere</button>
      <ThreadCard
        editor={on.editor}
        at={() => on.find('brave')}
        holdsText={holdsText}
        onClose={onClose}
      >
        <button type="button">Inside</button>
      </ThreadCard>
    </>,
  );
  const card = screen.getByRole('button', { name: 'Inside' }).closest('.thread-card');
  if (!(card instanceof HTMLElement)) throw new Error('no card');
  return { on, card, onClose, where };
}

const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      }),
  );

test('sits below its text, its left edge at the text’s start, inside the page', () => {
  const { card } = setup();
  // 320 - 50, and a gap of 8.
  expect(card.style.top).toBe('278px');
  expect(card.style.left).toBe('20px');
});

test('stays inside the page when its text is near the right edge', () => {
  const { card } = setup({ text: { top: 300, bottom: 320, left: 700 } });
  // The page is 640 wide and the card 300.
  expect(card.style.left).toBe('340px');
});

test('goes above its text when there is no room below', () => {
  // jsdom's window is 768 high: 720 + 8 + 200 doesn't fit.
  const { card } = setup({ text: { top: 700, bottom: 720, left: 120 } });
  // 700 - 8 - 200 - 50.
  expect(card.style.top).toBe('442px');
});

test('is laid over the page, outside the editor’s own elements', () => {
  const { card, on } = setup();
  expect(card.classList.contains('thread-card')).toBe(true);
  expect(on.editor.view.dom.parentElement?.contains(card)).toBe(false);
});

test('follows its text when an edit above moves it', async () => {
  const { card, on, where } = setup();
  where.top = 340;
  where.bottom = 360;
  act(() => {
    on.editor.commands.insertContentAt(0, '<p>A new line</p>');
  });
  await nextFrame();
  expect(card.style.top).toBe('318px');
});

test('follows its text by where it is now, not where it was when the card opened', async () => {
  const { card, on } = setup();
  // Each position 10 px further down the window.
  vi.spyOn(on.editor.view, 'coordsAtPos').mockImplementation((pos) => ({
    top: pos * 10,
    bottom: pos * 10 + 20,
    left: 120,
    right: 120,
  }));
  act(() => {
    on.editor.commands.insertContentAt(0, '<p>One</p><p>Two</p>');
  });
  await nextFrame();
  const end = on.find('brave').to;
  // Below the end of "brave", where it is now: + 20 + 8 − 50.
  expect(card.style.top).toBe(`${String(end * 10 + 20 + 8 - 50)}px`);
});

test('closes on Escape, an outside click, and Tab out', () => {
  const { onClose } = setup();
  const inside = screen.getByRole('button', { name: 'Inside' });
  fireEvent.keyDown(inside, { key: 'Escape' });
  expect(onClose).toHaveBeenLastCalledWith('escape');
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
  expect(onClose).toHaveBeenLastCalledWith('outside');
  fireEvent.focusOut(inside, { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
  expect(onClose).toHaveBeenLastCalledWith('tab');
  expect(onClose).toHaveBeenCalledTimes(3);
});

test('an Escape something inside has handled already is left alone', () => {
  const { onClose } = setup();
  const inside = screen.getByRole('button', { name: 'Inside' });
  inside.addEventListener('keydown', (event) => {
    event.preventDefault();
  });
  fireEvent.keyDown(inside, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
});

test('a click on a highlight is left to the page, which opens that thread', () => {
  const { onClose, on } = setup();
  const highlight = document.createElement('span');
  highlight.className = 'comment-highlight';
  on.editor.view.dom.append(highlight);
  fireEvent.pointerDown(highlight);
  expect(onClose).not.toHaveBeenCalled();
});

test('a click or focus moving inside does not close it', () => {
  const { onClose, card } = setup();
  const inside = screen.getByRole('button', { name: 'Inside' });
  fireEvent.pointerDown(inside);
  fireEvent.focusOut(inside, { relatedTarget: card });
  expect(onClose).not.toHaveBeenCalled();
});

test('holding text, it stays open on an outside click, Tab out and Escape', () => {
  const { onClose } = setup({ holdsText: true });
  const inside = screen.getByRole('button', { name: 'Inside' });
  fireEvent.keyDown(inside, { key: 'Escape' });
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
  fireEvent.focusOut(inside, { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
  expect(onClose).not.toHaveBeenCalled();
});
