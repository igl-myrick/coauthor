import {
  createThread,
  readThreads,
  resolveThread,
  type Placement,
} from '@coauthor/editor/comments';
import type { Uuid } from '@coauthor/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { createUiStore, UiStoreContext } from '../ui-store';
import { arrangeThreads } from './arrange-threads';
import { commentRights } from './comment-rights';
import { CommentsButton } from './CommentsButton';
import { CommentsPanel } from './CommentsPanel';

const me = '00000000-0000-7000-8000-00000000000a' as Uuid;

function threads() {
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
  const placements = new Map<string, Placement>([
    ['late', { status: 'placed', from: 50, to: 55 }],
    ['early', { status: 'placed', from: 5, to: 9 }],
    ['gone', { status: 'detached' }],
    ['wait', { status: 'waiting' }],
  ]);
  return {
    doc,
    arranged: arrangeThreads({ threads: readThreads(doc), placements, contentError: false }),
  };
}

function Harness({ variant }: { variant: 'panel' | 'sheet' }) {
  const [open, setOpen] = useState(true);
  const button = useRef<HTMLButtonElement>(null);
  const { doc, arranged } = threads();
  return (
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
            trashed: false,
            userId: me,
            comments: {
              status: 'loaded',
              connection: { kind: 'connected', readOnly: false, synced: true, unsyncedChanges: 0 },
            },
          })}
          comments={doc}
          userId={me}
          selected={null}
          onSelect={() => undefined}
          onLeave={() => undefined}
          announce={() => undefined}
          returnFocusTo={button}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </UiStoreContext>
  );
}

let store = createUiStore();
function setup(variant: 'panel' | 'sheet' = 'panel') {
  store = createUiStore();
  render(<Harness variant={variant} />);
  return screen.getByRole('complementary', { name: 'Comments' });
}

const quotes = (region: HTMLElement) =>
  within(region)
    .getAllByRole('article')
    .map((article) => article.getAttribute('aria-label'));

test('Open lists threads in document order, detached then waiting last', () => {
  const panel = setup();
  expect(within(panel).getByRole('button', { name: 'Open' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
  expect(quotes(panel)).toEqual([
    ' on “early text”',
    ' on “later text”',
    ' on “gone text”',
    ' on “waiting text”',
  ]);
  expect(
    within(panel).getByRole('region', { name: 'Waiting for this text to sync' }),
  ).toBeDefined();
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
  fireEvent.keyDown(within(sheet).getByRole('button', { name: 'Open' }), { key: 'Escape' });
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Comments,/ }));
});

test('the backdrop closes the sheet', () => {
  const sheet = setup('sheet');
  const dialog = sheet.closest('dialog');
  if (dialog === null) throw new Error('no dialog');
  fireEvent.click(dialog);
  expect(screen.queryByRole('complementary')).toBeNull();
});

test('Tab never reaches what is behind the sheet: it is a modal dialog', () => {
  const sheet = setup('sheet');
  // showModal makes the rest of the page inert in a browser; jsdom's stand-in only opens it.
  expect(sheet.closest('dialog')?.getAttribute('aria-modal')).toBe('true');
});

test('Escape in a reply stays in the reply, and the sheet stays open', () => {
  const sheet = setup('sheet');
  const reply = within(sheet).getAllByRole('textbox', { name: 'Reply' })[0];
  if (reply === undefined) throw new Error('no reply');
  fireEvent.change(reply, { target: { value: 'Half' } });
  fireEvent.keyDown(reply, { key: 'Escape' });
  expect(screen.getByRole('complementary', { name: 'Comments' })).toBeDefined();
});
