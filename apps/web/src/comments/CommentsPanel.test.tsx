import {
  createThread,
  readThreads,
  resolveThread,
  type Placement,
} from '@coauthor/editor/comments';
import type { Uuid } from '@coauthor/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { createPreferencesStore, PreferencesStoreContext } from '../preferences-store';
import { createUiStore, UiStoreContext } from '../ui-store';
import { arrangeThreads } from './arrange-threads';
import { commentRights } from './comment-rights';
import { CommentsButton } from './CommentsButton';
import { CommentsPanel } from './CommentsPanel';

const me = '00000000-0000-7000-8000-00000000000a' as Uuid;

/** The threads; with `lost` false, the detached and waiting ones are on the page too. */
function threads(arrived = false, lost = true) {
  const doc = new Y.Doc();
  const add = (id: string, quote: string) => {
    createThread(doc, {
      id,
      commentId: `${id}-1`,
      authorId: me,
      body: `About ${quote}`,
      anchor: [1, 0, 1],
      quote,
    });
  };
  add('late', 'later text');
  add('early', 'early text');
  add('gone', 'gone text');
  add('wait', 'waiting text');
  add('done', 'done text');
  resolveThread(doc, 'done', me);
  // Someone else's, arriving while the list is open.
  if (arrived) add('new', 'new text');
  const placements = new Map<string, Placement>([
    ['new', { status: 'placed', from: 1, to: 4 }],
    ['late', { status: 'placed', from: 50, to: 55 }],
    ['early', { status: 'placed', from: 5, to: 9 }],
    ['gone', lost ? { status: 'detached' } : { status: 'placed', from: 60, to: 64 }],
    ['wait', lost ? { status: 'waiting' } : { status: 'placed', from: 70, to: 74 }],
  ]);
  return {
    doc,
    arranged: arrangeThreads({ threads: readThreads(doc), placements, contentError: false }),
  };
}

function Harness({
  variant,
  arrived = false,
  only = null,
  onShowAll = () => undefined,
  lost = true,
}: {
  variant: 'panel' | 'sheet';
  arrived?: boolean;
  lost?: boolean;
  only?: string | null;
  onShowAll?: () => void;
}) {
  const [open, setOpen] = useState(true);
  const button = useRef<HTMLButtonElement>(null);
  const { doc, arranged } = threads(arrived, lost);
  return (
    <PreferencesStoreContext value={preferences}>
      <UiStoreContext value={store}>
        <CommentsButton
          ref={button}
          count={arranged.open.length}
          open={open}
          onToggle={() => {
            setOpen(!open);
          }}
        />
        <button type="button">Behind</button>
        {open && (
          <CommentsPanel
            variant={variant}
            arranged={arranged}
            composer={null}
            people={new Map()}
            rights={commentRights({
              role: 'editor',
              userId: me,
              write: true,
            })}
            comments={doc}
            userId={me}
            selected={null}
            onSelect={() => undefined}
            onLeave={() => undefined}
            announce={() => undefined}
            only={only}
            onShowAll={onShowAll}
            returnFocusTo={button}
            onClose={() => {
              setOpen(false);
            }}
          />
        )}
      </UiStoreContext>
    </PreferencesStoreContext>
  );
}

let store = createUiStore();
let preferences = createPreferencesStore();
function setup(
  variant: 'panel' | 'sheet' = 'panel',
  props: { only?: string; onShowAll?: () => void; lost?: boolean } = {},
) {
  store = createUiStore();
  localStorage.clear();
  preferences = createPreferencesStore();
  const view = render(<Harness variant={variant} {...props} />);
  return Object.assign(screen.getByRole('complementary', { name: 'Comments' }), {
    arrive: () => {
      view.rerender(<Harness variant={variant} {...props} arrived />);
    },
  });
}

/** Opens the first thread's reply field and gives its text box. */
function openReply(region: HTMLElement): HTMLElement {
  const button = within(region).getAllByRole('button', { name: 'Reply…' })[0];
  if (button === undefined) throw new Error('no reply field');
  fireEvent.click(button);
  return within(region).getByRole('textbox', { name: 'Reply' });
}

const quotes = (region: HTMLElement) =>
  within(region)
    .getAllByRole('article')
    .map((article) => article.getAttribute('aria-label'));

test('the views are Open, Lost and Resolved', () => {
  const panel = setup();
  const views = within(within(panel).getByRole('group', { name: 'Show' })).getAllByRole('button');
  expect(views.map((view) => view.textContent)).toEqual(['Open', 'Lost', 'Resolved']);
  expect(views.map((view) => view.getAttribute('aria-pressed'))).toEqual([
    'true',
    'false',
    'false',
  ]);
});

test('Open lists only threads on the page, in document order', () => {
  const panel = setup();
  expect(quotes(panel)).toEqual([' on “early text”', ' on “later text”']);
  expect(
    within(panel).queryByRole('region', { name: 'Text no longer in the document' }),
  ).toBeNull();
});

test('Lost lists detached, then waiting threads, under their headings', () => {
  const panel = setup();
  fireEvent.click(within(panel).getByRole('button', { name: 'Lost' }));
  expect(store.getState().comments.panelView).toBe('lost');
  expect(quotes(panel)).toEqual([' on “gone text”', ' on “waiting text”']);
  const headings = within(panel)
    .getAllByRole('heading')
    .map((heading) => heading.textContent);
  expect(headings).toEqual(['Text no longer in the document', 'Waiting for this text to sync']);
});

test('with nothing lost, Lost says so', () => {
  const panel = setup('panel', { lost: false });
  fireEvent.click(within(panel).getByRole('button', { name: 'Lost' }));
  expect(within(panel).queryAllByRole('article')).toEqual([]);
  expect(within(panel).getByText('No lost threads')).toBeDefined();
});

test('Show all threads is a switch at the top of the panel', () => {
  const panel = setup();
  const toggle = within(panel).getByRole('switch', { name: 'Show all threads' });
  expect((toggle as HTMLInputElement).checked).toBe(false);
  fireEvent.click(toggle);
  expect(preferences.getState().showAllThreads).toBe(true);
  expect((toggle as HTMLInputElement).checked).toBe(true);
});

test('the sheet can show one thread, and All comments shows the rest', () => {
  const onShowAll = vi.fn();
  const sheet = setup('sheet', { only: 'late', onShowAll });
  expect(quotes(sheet)).toEqual([' on “later text”']);
  expect(within(sheet).queryByRole('group', { name: 'Show' })).toBeNull();
  fireEvent.click(within(sheet).getByRole('button', { name: 'All comments' }));
  expect(onShowAll).toHaveBeenCalled();
});

test('Resolved is the only place resolved threads show', () => {
  const panel = setup();
  fireEvent.click(within(panel).getByRole('button', { name: 'Resolved' }));
  expect(store.getState().comments.panelView).toBe('resolved');
  expect(quotes(panel)).toEqual([' on “done text”']);
  expect(within(panel).getByRole('button', { name: 'Reopen' })).toBeDefined();
});

test('the panel closes from its button, and focus returns to Comments', () => {
  const panel = setup();
  fireEvent.click(within(panel).getByRole('button', { name: 'Close comments' }));
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Comments,/ }));
});

test('a sheet at phone width; Escape closes it and focus returns to the button', () => {
  const sheet = setup('sheet');
  const dialog = sheet.closest('dialog');
  expect(dialog?.open).toBe(true);
  if (dialog === null) throw new Error('no dialog');
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Comments,/ }));
});

test('a drag from the sheet onto the backdrop, as when selecting text, leaves it open', () => {
  const sheet = setup('sheet');
  const dialog = sheet.closest('dialog');
  if (dialog === null) throw new Error('no dialog');
  fireEvent.pointerDown(sheet);
  fireEvent.click(dialog);
  expect(dialog.open).toBe(true);
});

test('the backdrop closes the sheet', () => {
  const sheet = setup('sheet');
  const dialog = sheet.closest('dialog');
  if (dialog === null) throw new Error('no dialog');
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  expect(screen.queryByRole('complementary')).toBeNull();
});

test('Tab never reaches what is behind the sheet: it is a modal dialog', () => {
  // showModal makes the rest of the page inert in a browser; jsdom's stand-in only opens it.
  const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
  setup('sheet');
  expect(showModal).toHaveBeenCalledTimes(1);
  showModal.mockRestore();
});

test('Escape in a reply closes only the reply; the sheet stays open', () => {
  const sheet = setup('sheet');
  const reply = openReply(sheet);
  fireEvent.change(reply, { target: { value: 'Half' } });
  fireEvent.keyDown(reply, { key: 'Escape' });
  expect(screen.getByRole('complementary', { name: 'Comments' })).toBeDefined();
  expect(within(sheet).queryByRole('textbox', { name: 'Reply' })).toBeNull();
});

test.each(['panel', 'sheet'] as const)(
  'someone else’s new thread never moves focus or scrolls, in the %s',
  (variant) => {
    const region = setup(variant);
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const reply = openReply(region);
    act(() => {
      reply.focus();
    });
    fireEvent.change(reply, { target: { value: 'Half' } });
    // Opening their own reply may have scrolled to it.
    scroll.mockClear();
    region.arrive();
    expect(quotes(screen.getByRole('complementary', { name: 'Comments' }))).toContain(
      ' on “new text”',
    );
    expect(document.activeElement).toBe(reply);
    expect(scroll).not.toHaveBeenCalled();
  },
);
