import { device, type Device } from '@coauthor/editor/testing';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useThreadFocus, type ThreadFocus } from './use-thread-focus';

let page: Device;
let focus: ThreadFocus;
const scrolled = vi.fn<(id: string | undefined) => void>();

beforeEach(() => {
  scrolled.mockClear();
  // jsdom has no scrollIntoView.
  Element.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled(this.dataset['threadId']);
  };
  page = device({ content: '<p>Hello</p>' });
  document.body.append(page.editor.view.dom);
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  page.editor.view.dom.remove();
  page.destroy();
});

function Threads({
  ids,
  resolved = [],
  shown = ids,
  card = false,
}: {
  ids: string[];
  resolved?: string[];
  /** Those on screen: a card shows one of all that are listed. */
  shown?: string[];
  card?: boolean;
}) {
  // eslint-disable-next-line react-hooks/globals -- the test's way to what the hook gives
  focus = useThreadFocus({ editor: page.editor, listed: ids, resolved });
  return (
    <>
      <div className={card ? 'thread-card' : undefined}>
        {shown.map((id) => (
          <article key={id} data-thread-id={id} tabIndex={-1} aria-label={id}>
            <button type="button">Reply to {id}</button>
          </article>
        ))}
      </div>
      <button type="button">Elsewhere</button>
    </>
  );
}

const thread = (id: string) => screen.getByRole('article', { name: id });
const focusOn = (name: string) => {
  act(() => {
    screen.getByRole('button', { name }).focus();
  });
};

test('a thread on screen is brought into view, and focused only when asked', () => {
  render(<Threads ids={['a', 'b']} />);
  focus.bring('b', { scroll: true });
  expect(scrolled).toHaveBeenCalledExactlyOnceWith('b');
  expect(document.activeElement).toBe(document.body);
  focus.bring('a', { focus: true });
  expect(document.activeElement).toBe(thread('a'));
  expect(scrolled).toHaveBeenCalledTimes(1);
});

test('a thread that is not on screen yet is focused once, when it is', () => {
  const view = render(<Threads ids={['a']} />);
  focus.bring('new', { focus: true });
  expect(document.activeElement).toBe(document.body);
  view.rerender(<Threads ids={['a', 'new']} />);
  expect(document.activeElement).toBe(thread('new'));
  focusOn('Elsewhere');
  view.rerender(<Threads ids={['a', 'new', 'c']} />);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Elsewhere' }));
});

test('when the thread someone was in goes, focus goes to the next, else the one before', () => {
  const view = render(<Threads ids={['a', 'b', 'c']} />);
  focusOn('Reply to b');
  view.rerender(<Threads ids={['a', 'c']} />);
  expect(document.activeElement).toBe(thread('c'));
  view.rerender(<Threads ids={['a']} />);
  expect(document.activeElement).toBe(thread('a'));
});

test('when the last thread goes, focus goes to the text, also on a read-only page', () => {
  for (const editable of [true, false]) {
    page.editor.setEditable(editable);
    // As ContentEditor makes it (4.10a).
    page.editor.view.dom.tabIndex = 0;
    const view = render(<Threads ids={['a']} />);
    focusOn('Reply to a');
    view.rerender(<Threads ids={[]} />);
    expect(document.activeElement).toBe(page.editor.view.dom);
    view.unmount();
  }
});

test('focus somewhere else stays there when a thread goes', () => {
  const view = render(<Threads ids={['a', 'b']} />);
  focusOn('Reply to a');
  focusOn('Elsewhere');
  view.rerender(<Threads ids={['b']} />);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Elsewhere' }));
});

test('knows whether focus was lost with the card', () => {
  const view = render(<Threads ids={['a']} card />);
  focusOn('Reply to a');
  expect(focus.lostWithCard()).toBe(false);
  // Its thread is still listed, but no longer shown.
  act(() => {
    (document.activeElement as HTMLElement).blur();
  });
  expect(focus.lostWithCard()).toBe(true);
  focusOn('Elsewhere');
  act(() => {
    (document.activeElement as HTMLElement).blur();
  });
  expect(focus.lostWithCard()).toBe(false);
  view.unmount();
});

test('when the next thread listed is not on screen, focus goes to one that is, else the text', () => {
  page.editor.view.dom.tabIndex = 0;
  const view = render(<Threads ids={['a', 'b', 'c']} shown={['a', 'b']} />);
  focusOn('Reply to b');
  view.rerender(<Threads ids={['a', 'c']} shown={['a']} />);
  expect(document.activeElement).toBe(thread('a'));
  view.rerender(<Threads ids={['c']} shown={[]} />);
  expect(document.activeElement).toBe(page.editor.view.dom);
});

test('when the resolved thread someone was in is reopened, focus goes to the next resolved, else the text', () => {
  page.editor.view.dom.tabIndex = 0;
  const view = render(<Threads ids={['a']} resolved={['r', 's']} shown={['r', 's']} />);
  focusOn('Reply to r');
  view.rerender(<Threads ids={['a', 'r']} resolved={['s']} shown={['s']} />);
  expect(document.activeElement).toBe(thread('s'));
  view.rerender(<Threads ids={['a', 'r', 's']} resolved={[]} shown={[]} />);
  expect(document.activeElement).toBe(page.editor.view.dom);
});
