import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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

test("a disabled button doesn't open, and disabling it closes the menu", () => {
  const entries: MenuEntry[] = [{ kind: 'item', label: 'One', onSelect: vi.fn() }];
  const { rerender } = render(<Menu label="Options" button="Open" entries={entries} />);
  fireEvent.click(menuButton());
  expect(screen.getByRole('menu')).toBeDefined();
  rerender(<Menu label="Options" button="Open" entries={entries} buttonDisabled />);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(menuButton()).toHaveProperty('disabled', true);
  fireEvent.click(menuButton());
  expect(screen.queryByRole('menu')).toBeNull();
});

describe('the popover', () => {
  // jsdom has no Popover API; these stand in for the browser's. As there, showing a popover
  // twice throws, and moving its element in the page hides it.
  let showPopover: ReturnType<typeof vi.fn>;
  let showing: Set<Element>;
  beforeEach(() => {
    showing = new Set();
    showPopover = vi.fn(function (this: HTMLElement) {
      if (showing.has(this)) throw new Error('already showing');
      showing.add(this);
    });
    const matches = Reflect.get(Element.prototype, 'matches') as (selector: string) => boolean;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return selector === ':popover-open' ? showing.has(this) : matches.call(this, selector);
    });
    for (const method of ['insertBefore', 'appendChild'] as const) {
      const original = Reflect.get(Node.prototype, method) as (...args: unknown[]) => unknown;
      vi.spyOn(Node.prototype, method).mockImplementation(function (
        this: Node,
        ...args: unknown[]
      ) {
        for (const element of showing)
          if ((args[0] as Node).contains(element)) showing.delete(element);
        return original.apply(this, args) as never;
      });
    }
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      value: showPopover,
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    vi.restoreAllMocks();
  });

  // By class: jsdom hides a [popover] it can't show, so it has no role to find it by.
  const popover = () => {
    const element = document.querySelector('.menu-popover');
    if (!(element instanceof HTMLElement)) throw new Error('no popover');
    return element;
  };

  const backdrop = () => document.querySelector<HTMLElement>('.menu-backdrop');

  /** Puts the menu button at `left`, its top edge at `top`, in a window `height` tall. */
  const placeButton = (left: number, top: number, height = 400) => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height);
    vi.spyOn(menuButton(), 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: left, y: top, width: 44, height: 44 }),
    );
  };

  test('opens in the top layer, so a scrolling ancestor (the short rail) cannot clip it', () => {
    renderMenu();
    fireEvent.click(menuButton());

    expect(popover().getAttribute('popover')).toBe('manual');
    expect(showPopover.mock.contexts).toContain(popover());
    // Only the sheet has a backdrop.
    expect(backdrop()?.hidden ?? true).toBe(true);
  });

  test('sits above its button, at its start edge', () => {
    renderMenu();
    placeButton(12, 300);

    fireEvent.click(menuButton());

    expect(popover().style.getPropertyValue('--menu-left')).toBe('12px');
    // From the window's bottom edge to the button's top edge.
    expect(popover().style.getPropertyValue('--menu-bottom')).toBe('100px');
  });

  test('follows its button when the window resizes or scrolls', () => {
    renderMenu();
    placeButton(12, 300);
    fireEvent.click(menuButton());

    placeButton(12, 200, 360);
    fireEvent(window, new Event('resize'));
    expect(popover().style.getPropertyValue('--menu-bottom')).toBe('160px');

    placeButton(12, 150, 360);
    fireEvent.scroll(window);
    expect(popover().style.getPropertyValue('--menu-bottom')).toBe('210px');
  });

  test('the phone sheet opens in the top layer too, so its backdrop covers the top bar', () => {
    installMatchMedia(false, 375);
    renderMenu();
    fireEvent.click(menuButton());

    expect(popover().dataset.variant).toBe('sheet');
    expect(popover().getAttribute('popover')).toBe('manual');
    // Over its backdrop.
    expect(showPopover.mock.contexts).toEqual([backdrop(), popover()]);
  });

  test('a tap outside the sheet lands on its backdrop, which closes it', () => {
    installMatchMedia(false, 375);
    renderMenu();
    fireEvent.click(menuButton());
    const dimmed = backdrop();
    if (dimmed === null) throw new Error('no backdrop');

    // Not at the press: the rest of the tap would then go to what is underneath.
    fireEvent.pointerDown(dimmed);
    expect(popover()).toBeDefined();
    fireEvent.click(dimmed);

    expect(document.querySelector('.menu-popover')).toBeNull();
    expect(document.activeElement).toBe(menuButton());
  });

  test('stays open, beside its button, when its row moves in the list', () => {
    const row = (name: string) => (
      <li key={name}>
        <Menu
          label={name}
          button="Open"
          entries={[{ kind: 'item', label: 'One', onSelect: vi.fn() }]}
        />
      </li>
    );
    const { rerender } = render(<ul>{[row('A'), row('B')]}</ul>);
    const button = screen.getByRole('button', { name: 'A' });
    const at = (top: number) =>
      vi
        .spyOn(button, 'getBoundingClientRect')
        .mockReturnValue(DOMRect.fromRect({ x: 12, y: top, width: 44, height: 44 }));
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(400);
    at(300);
    fireEvent.click(button);

    at(350);
    rerender(<ul>{[row('B'), row('A')]}</ul>);

    expect(showing.has(popover())).toBe(true);
    // Focus too, which jsdom can't give to a [popover]'s contents: e2e/lists.e2e.ts.
    expect(popover().style.getPropertyValue('--menu-bottom')).toBe('50px');
  });

  test('turning the phone while the menu is open keeps it open', () => {
    const media = installMatchMedia(false, 375);
    renderMenu();
    fireEvent.click(menuButton());
    act(() => {
      media.setWidth(1280);
    });

    expect(popover().dataset.variant).toBe('popover');
    expect(popover().style.getPropertyValue('--menu-left')).not.toBe('');
    expect(showing.has(popover())).toBe(true);
    expect(backdrop()?.hidden ?? true).toBe(true);
  });

  test('turning the phone upright while the menu is open keeps it over its backdrop', () => {
    const media = installMatchMedia(false, 844);
    renderMenu();
    fireEvent.click(menuButton());
    act(() => {
      media.setWidth(390);
    });

    expect(popover().dataset.variant).toBe('sheet');
    expect(backdrop()?.hidden).toBe(false);
    // The top layer's order: the last shown is on top.
    expect([...showing]).toEqual([backdrop(), popover()]);
  });

  // A 44 px button in a 400 px window.
  test.each([
    [100, 200, 'below'], // fits below
    [300, 200, 'above'], // doesn't fit below; more room above
    [150, 390, 'below'], // fits on neither side; more room below
  ] as const)('auto: a button at %i with a %i px menu opens %s', (top, height, side) => {
    render(
      <Menu
        label="Options"
        button="Open"
        placement="auto"
        entries={[{ kind: 'item', label: 'One', onSelect: vi.fn() }]}
      />,
    );
    placeButton(12, top);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(height);

    fireEvent.click(menuButton());

    expect(popover().dataset.placement).toBe(side);
    const edge = side === 'below' ? ['--menu-top', top + 44] : ['--menu-bottom', 400 - top];
    expect(popover().style.getPropertyValue(String(edge[0]))).toBe(`${edge[1]}px`);
  });
});

describe('for the formatting toolbar', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const popover = () => {
    const element = document.querySelector('.menu-popover');
    if (!(element instanceof HTMLElement)) throw new Error('no popover');
    return element;
  };

  test('placement defaults to above', () => {
    renderMenu();
    fireEvent.click(menuButton());
    expect(popover().dataset.placement).toBe('above');
    expect(popover().style.getPropertyValue('--menu-bottom')).not.toBe('');
  });

  test('placement below sets the top from the button', () => {
    render(
      <Menu
        label="Options"
        button="Open"
        placement="below"
        entries={[{ kind: 'item', label: 'One', onSelect: vi.fn() }]}
      />,
    );
    vi.spyOn(menuButton(), 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 20, y: 60, width: 44, height: 44 }),
    );
    fireEvent.click(menuButton());
    expect(popover().dataset.placement).toBe('below');
    expect(popover().style.getPropertyValue('--menu-top')).toBe('104px');
    expect(popover().style.getPropertyValue('--menu-left')).toBe('20px');
  });

  test('placement below is still a sheet on a phone', () => {
    installMatchMedia(false, 375);
    render(
      <Menu
        label="Options"
        button="Open"
        placement="below"
        entries={[{ kind: 'item', label: 'One', onSelect: vi.fn() }]}
      />,
    );
    fireEvent.click(menuButton());
    expect(popover().dataset.variant).toBe('sheet');
    installMatchMedia(false, 1280);
  });

  test('a checkbox entry is a menuitemcheckbox', () => {
    const onSelect = vi.fn();
    render(
      <Menu
        label="Options"
        button="Open"
        entries={[
          { kind: 'checkbox', label: 'Strikethrough', checked: true, onSelect },
          { kind: 'checkbox', label: 'Inline code', checked: false, onSelect: vi.fn() },
        ]}
      />,
    );
    fireEvent.click(menuButton());
    const on = screen.getByRole('menuitemcheckbox', { name: 'Strikethrough' });
    expect(on.getAttribute('aria-checked')).toBe('true');
    expect(
      screen.getByRole('menuitemcheckbox', { name: 'Inline code' }).getAttribute('aria-checked'),
    ).toBe('false');
    fireEvent.click(on);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('the button takes a ref and a tab index', () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <Menu
        label="Options"
        button="Open"
        buttonRef={ref}
        buttonTabIndex={-1}
        entries={[{ kind: 'item', label: 'One', onSelect: vi.fn() }]}
      />,
    );
    expect(ref.current).toBe(menuButton());
    expect(menuButton().tabIndex).toBe(-1);
    // Menu still uses its own ref: the popover opens and focus returns on Escape.
    fireEvent.click(menuButton());
    key('Escape');
    expect(document.activeElement).toBe(menuButton());
  });
});

describe('near the right edge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a menu below its button stays inside the window', () => {
    render(
      <Menu
        label="Options"
        button="Open"
        placement="below"
        entries={[{ kind: 'item', label: 'One', onSelect: vi.fn() }]}
      />,
    );
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
    vi.spyOn(menuButton(), 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 700, y: 60, width: 44, height: 44 }),
    );
    fireEvent.click(menuButton());
    const popover = document.querySelector<HTMLElement>('.menu-popover');
    // 800 − 300 − 8 px margin.
    expect(popover?.style.getPropertyValue('--menu-left')).toBe('492px');
  });
});

describe('tone', () => {
  function renderToned() {
    const entries: MenuEntry[] = [
      { kind: 'item', label: 'Make owner', onSelect: vi.fn() },
      { kind: 'item', label: 'Revoke access', tone: 'danger', onSelect: vi.fn() },
    ];
    render(<Menu label="Options" button="Open" entries={entries} />);
    fireEvent.click(menuButton());
  }

  test('an item with the danger tone is marked', () => {
    renderToned();
    expect(item('Revoke access').dataset.tone).toBe('danger');
  });

  test('items without a tone carry none', () => {
    renderToned();
    expect(item('Make owner').dataset.tone).toBeUndefined();
  });
});

test("an item's hint is shown and read as its description, not its name", () => {
  render(
    <Menu
      label="Options"
      button="Open"
      entries={[
        {
          kind: 'item',
          label: 'Make a copy',
          disabled: true,
          hint: 'You need to be online to make a copy',
          onSelect: vi.fn(),
        },
      ]}
    />,
  );
  fireEvent.click(menuButton());
  // The name is the label alone; the hint is the description.
  const entry = item('Make a copy');
  const describedBy = entry.getAttribute('aria-describedby');
  if (describedBy === null) throw new Error('no description');
  expect(document.getElementById(describedBy)?.textContent).toBe(
    'You need to be online to make a copy',
  );
  expect(entry.textContent).toContain('You need to be online to make a copy');
});
