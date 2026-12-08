import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { Menu, type MenuEntry } from './Menu';

function renderMenu(overrides: { oneDisabled?: boolean } = {}) {
  const spies = { one: vi.fn(), two: vi.fn(), a: vi.fn(), b: vi.fn() };
  const entries: MenuEntry[] = [
    { kind: 'item', label: 'One', onSelect: spies.one, disabled: overrides.oneDisabled },
    { kind: 'item', label: 'Two', onSelect: spies.two },
    {
      kind: 'group',
      label: 'Pick',
      entries: [
        { kind: 'radio', label: 'A', checked: true, onSelect: spies.a },
        { kind: 'radio', label: 'B', checked: false, onSelect: spies.b },
      ],
    },
  ];
  render(
    <>
      <Menu label="Options" button="Open" entries={entries} />
      <button type="button">Elsewhere</button>
    </>,
  );
  return spies;
}

const menuButton = () => screen.getByRole('button', { name: 'Options' });
const item = (name: string) => screen.getByRole('menuitem', { name });
const radio = (name: string) => screen.getByRole('menuitemradio', { name });
const key = (key: string) => {
  if (document.activeElement === null) throw new Error('nothing focused');
  fireEvent.keyDown(document.activeElement, { key });
};

test('opens on click and focuses the first item', () => {
  renderMenu();
  expect(menuButton().getAttribute('aria-haspopup')).toBe('menu');
  expect(menuButton().getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('menu')).toBeNull();

  fireEvent.click(menuButton());

  expect(menuButton().getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('menu', { name: 'Options' })).toBeDefined();
  expect(document.activeElement).toBe(item('One'));
  expect(item('One').tabIndex).toBe(0);
  expect(item('Two').tabIndex).toBe(-1);
});

test('ArrowUp on the button opens at the last item', () => {
  renderMenu();
  fireEvent.keyDown(menuButton(), { key: 'ArrowUp' });
  expect(document.activeElement).toBe(radio('B'));
});

test('arrows move focus and wrap', () => {
  renderMenu();
  fireEvent.click(menuButton());

  key('ArrowDown');
  key('ArrowDown');
  key('ArrowDown');
  expect(document.activeElement).toBe(radio('B'));
  key('ArrowDown');
  expect(document.activeElement).toBe(item('One'));
  key('ArrowUp');
  expect(document.activeElement).toBe(radio('B'));
  key('Home');
  expect(document.activeElement).toBe(item('One'));
  key('End');
  expect(document.activeElement).toBe(radio('B'));
  expect(radio('B').tabIndex).toBe(0);
  expect(item('One').tabIndex).toBe(-1);
});

test('radios report their state', () => {
  renderMenu();
  fireEvent.click(menuButton());
  expect(radio('A').getAttribute('aria-checked')).toBe('true');
  expect(radio('B').getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('group', { name: 'Pick' })).toBeDefined();
});

test('selecting calls onSelect and closes', () => {
  const spies = renderMenu();
  fireEvent.click(menuButton());
  key('ArrowDown');
  key('Enter');

  expect(spies.two).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(menuButton());
});

test('a click selects too', () => {
  const spies = renderMenu();
  fireEvent.click(menuButton());
  fireEvent.click(radio('B'));
  expect(spies.b).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('Escape closes and returns focus', () => {
  renderMenu();
  fireEvent.click(menuButton());
  key('Escape');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(menuButton());
});

test('Tab closes the menu', () => {
  renderMenu();
  fireEvent.click(menuButton());
  const before = document.activeElement;
  key('Tab');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(menuButton().getAttribute('aria-expanded')).toBe('false');
  expect(before).not.toBe(menuButton());
});

test('a pointerdown outside closes it', () => {
  renderMenu();
  fireEvent.click(menuButton());
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a pointerdown inside keeps it open', () => {
  renderMenu();
  fireEvent.click(menuButton());
  fireEvent.pointerDown(item('Two'));
  expect(screen.getByRole('menu')).toBeDefined();
});

test('a disabled item is skipped by selection', () => {
  const spies = renderMenu({ oneDisabled: true });
  fireEvent.click(menuButton());
  expect(item('One').getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(item('One'));

  key('Enter');
  fireEvent.click(item('One'));

  expect(spies.one).not.toHaveBeenCalled();
  expect(screen.getByRole('menu')).toBeDefined();
});

test('is a bottom sheet on phones', () => {
  installMatchMedia(false, 375);
  const { unmount } = render(<Menu label="Options" button="Open" entries={[]} />);
  fireEvent.click(menuButton());
  expect(document.querySelector('.menu-popover')?.getAttribute('data-variant')).toBe('sheet');
  unmount();

  installMatchMedia(false, 1280);
  render(<Menu label="Options" button="Open" entries={[]} />);
  fireEvent.click(menuButton());
  expect(document.querySelector('.menu-popover')?.getAttribute('data-variant')).toBe('popover');
});

test('shows its header outside the menu', () => {
  render(<Menu label="Options" button="Open" header={<p>Heading text</p>} entries={[]} />);
  fireEvent.click(menuButton());
  expect(screen.getByText('Heading text').closest('[role="menu"]')).toBeNull();
});

test('Enter or Space on the button opens at the first item', () => {
  renderMenu();
  fireEvent.keyDown(menuButton(), { key: ' ' });
  expect(document.activeElement).toBe(item('One'));
  key('Escape');
  fireEvent.keyDown(menuButton(), { key: 'Enter' });
  expect(document.activeElement).toBe(item('One'));
});

test("a Space keyup on the button doesn't click it", () => {
  // Choosing with Space moves focus to the button before the keyup; Firefox would click it.
  renderMenu();
  expect(fireEvent.keyUp(menuButton(), { key: ' ' })).toBe(false);
});

test('the button can carry a longer name than the menu', () => {
  render(
    <Menu label="Account" buttonLabel="Ada Lovelace, Account" button="Ada Lovelace" entries={[]} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ada Lovelace, Account' }));
  expect(screen.getByRole('menu', { name: 'Account' })).toBeDefined();
});
