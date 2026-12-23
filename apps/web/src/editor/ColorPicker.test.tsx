import type { StoredColor } from '@coauthor/editor';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { ColorPicker } from './ColorPicker';

afterEach(() => {
  installMatchMedia(false, 1280);
});

function renderPicker(kind: 'text' | 'highlight' = 'text', current: StoredColor | null = null) {
  const onPick = vi.fn();
  const onClear = vi.fn();
  render(<ColorPicker kind={kind} current={current} onPick={onPick} onClear={onClear} />);
  const name = kind === 'text' ? 'Text color' : 'Highlight';
  const open = () => {
    fireEvent.click(screen.getByRole('button', { name }));
  };
  return { onPick, onClear, open, name };
}

const NAMES = ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Pink', 'Gray'];
const swatch = (name: string) => screen.getByRole('radio', { name });

test('opens a named radio group of the eight presets', () => {
  renderPicker().open();
  const group = screen.getByRole('radiogroup', { name: 'Text color' });
  expect(
    [...group.querySelectorAll('[role="radio"]')].map((r) => r.getAttribute('aria-label')),
  ).toEqual(NAMES);
});

test('the current preset is checked', () => {
  renderPicker('text', 'preset:blue').open();
  expect(swatch('Blue').getAttribute('aria-checked')).toBe('true');
  expect(swatch('Red').getAttribute('aria-checked')).toBe('false');
});

test.each(['#123456', 'preset:teal'] as const)('%s checks no swatch', (current) => {
  renderPicker('text', current).open();
  expect(screen.queryAllByRole('radio', { checked: true })).toEqual([]);
});

test('a swatch picks its preset and closes', () => {
  const { onPick, open } = renderPicker();
  open();
  fireEvent.click(swatch('Green'));
  expect(onPick).toHaveBeenCalledWith('preset:green');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('arrow keys move between swatches and wrap', () => {
  renderPicker().open();
  expect(document.activeElement).toBe(swatch('Red'));
  fireEvent.keyDown(swatch('Red'), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(swatch('Orange'));
  fireEvent.keyDown(swatch('Orange'), { key: 'ArrowLeft' });
  fireEvent.keyDown(swatch('Red'), { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(swatch('Gray'));
});

test('focus opens on the checked swatch', () => {
  renderPicker('text', 'preset:pink').open();
  expect(document.activeElement).toBe(swatch('Pink'));
});

test('None clears', () => {
  const { onClear, onPick, open } = renderPicker('text', 'preset:red');
  open();
  fireEvent.click(screen.getByRole('button', { name: 'None' }));
  expect(onClear).toHaveBeenCalledTimes(1);
  expect(onPick).not.toHaveBeenCalled();
});

const customInput = () => screen.getByLabelText<HTMLInputElement>('Custom color');
/** Picks in the browser's color window, then closes it. */
function pickCustom(value: string) {
  fireEvent.input(customInput(), { target: { value } });
  fireEvent.change(customInput(), { target: { value } });
}

test('a custom color waits for Apply, which has focus once it is picked', () => {
  const { onPick, open } = renderPicker();
  open();
  expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  fireEvent.input(customInput(), { target: { value: '#111111' } });
  // Still picking: focus stays out of the way of the browser's color window.
  expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Apply' }));
  pickCustom('#336699');
  expect(onPick).not.toHaveBeenCalled();
  const apply = screen.getByRole('button', { name: 'Apply' });
  expect(document.activeElement).toBe(apply);
  fireEvent.click(apply);
  expect(onPick.mock.calls).toEqual([['#336699']]);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('Cancel backs out of a custom color: nothing changes, and focus is on the button', () => {
  const { onPick, onClear, open, name } = renderPicker('text', '#123456');
  open();
  pickCustom('#336699');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onPick).not.toHaveBeenCalled();
  expect(onClear).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('button', { name }));
  open();
  expect(customInput().value).toBe('#123456');
  expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
});

test('picking again before Apply applies the last one', () => {
  const { onPick, open } = renderPicker();
  open();
  pickCustom('#336699');
  pickCustom('#996633');
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  expect(onPick.mock.calls).toEqual([['#996633']]);
});

test('Escape after picking a custom color changes nothing', () => {
  const { onPick, open } = renderPicker();
  open();
  pickCustom('#336699');
  fireEvent.keyDown(screen.getByRole('button', { name: 'Apply' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onPick).not.toHaveBeenCalled();
});

test('custom starts at the current custom color', () => {
  renderPicker('text', '#123456').open();
  expect(screen.getByLabelText<HTMLInputElement>('Custom color').value).toBe('#123456');
});

// A color input says nothing when the color picked is the one it had: starting at black, picking
// black would do nothing.
test.each([
  ['text', null, '--co-page-color', '#e2e4e9', '#e2e4e9'],
  ['text', 'preset:blue', '--co-text-blue', '#8ab4f8', '#8ab4f8'],
  ['highlight', null, '--co-page-bg', '#16181c', '#16181c'],
  // As a production build shortens it.
  ['highlight', null, '--co-page-bg', '#fff', '#ffffff'],
  ['highlight', 'preset:teal', '--co-page-bg', '#16181c', '#16181c'],
] as const)('custom for %s starts at the color %s shows as', (kind, current, name, css, hex) => {
  document.documentElement.style.setProperty(name, css);
  renderPicker(kind, current).open();
  expect(screen.getByLabelText<HTMLInputElement>('Custom color').value).toBe(hex);
  document.documentElement.style.removeProperty(name);
});

test('Escape closes without a change and focuses the button', () => {
  const { onPick, onClear, open, name } = renderPicker();
  open();
  fireEvent.keyDown(swatch('Red'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onPick).not.toHaveBeenCalled();
  expect(onClear).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('button', { name }));
});

test('a click outside closes it', () => {
  renderPicker().open();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('highlight swatches are named the same', () => {
  renderPicker('highlight').open();
  expect(screen.getByRole('radiogroup', { name: 'Highlight' })).toBeDefined();
  expect(swatch('Yellow')).toBeDefined();
});

test('on a phone it is a sheet', () => {
  installMatchMedia(false, 375);
  renderPicker().open();
  expect(screen.getByRole('dialog', { name: 'Text color' }).dataset.variant).toBe('sheet');
});

test('a click outside while choosing a custom color keeps the panel, so the color can be applied', () => {
  const { onPick, open } = renderPicker();
  open();
  const input = screen.getByLabelText<HTMLInputElement>('Custom color');
  input.focus();
  // The browser's color picker closing: its click can land on the page.
  fireEvent.pointerDown(document.body);
  expect(screen.getByRole('dialog', { name: 'Text color' })).toBeDefined();
  pickCustom('#336699');
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  expect(onPick).toHaveBeenCalledWith('#336699');
});

test('Shift+Tab out of the color panel closes it', () => {
  const { open, name } = renderPicker();
  open();
  fireEvent.focusOut(swatch('Red'), { relatedTarget: screen.getByRole('button', { name }) });
  expect(screen.queryByRole('dialog')).toBeNull();
});
