import { createThread, readThreads, type Thread } from '@coauthor/editor/comments';
import type { Uuid } from '@coauthor/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { device, THREE_LINES, type Device } from '../test/comment-devices';
import { createUiStore, UiStoreContext } from '../ui-store';
import { arrangeThreads } from './arrange-threads';
import { commentRights } from './comment-rights';
import { CommentsMargin } from './CommentsMargin';

const me = '00000000-0000-7000-8000-00000000000a' as Uuid;
const devices: Device[] = [];

beforeAll(() => {
  // jsdom lays nothing out: ProseMirror measures ranges for coordinates.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(() => {
  for (const opened of devices.splice(0)) opened.destroy();
});

function setup() {
  const on = device({ content: THREE_LINES });
  devices.push(on);
  on.comment('brave', 'a');
  const store = createUiStore();
  const rights = commentRights({
    role: 'commenter',
    trashed: false,
    userId: me,
    comments: {
      status: 'loaded',
      connection: { kind: 'connected', readOnly: false, synced: true, unsyncedChanges: 0 },
    },
  });
  const ui = (threads: readonly Thread[] = readThreads(on.comments)) => (
    <UiStoreContext value={store}>
      <CommentsMargin
        editor={on.editor}
        arranged={arrangeThreads({
          threads,
          placements: new Map(
            threads.map((thread) => [
              thread.id,
              thread.id === 'gone'
                ? { status: 'detached' }
                : { status: 'placed', ...on.find('brave') },
            ]),
          ),
          contentError: false,
        })}
        people={new Map()}
        rights={rights}
        comments={on.comments}
        userId={me}
        selected={null}
        onSelect={() => undefined}
        onLeave={() => undefined}
        announce={() => undefined}
        composer={null}
      />
    </UiStoreContext>
  );
  const view = render(ui());
  return { on, ui, rerender: (threads?: readonly Thread[]) => view.rerender(ui(threads)) };
}

test('is a complementary region named Comments, with a card per open thread', () => {
  setup();
  const margin = screen.getByRole('complementary', { name: 'Comments' });
  expect(within(margin).getAllByRole('article')).toHaveLength(1);
});

test('detached threads come last, under their heading, with their quote', () => {
  const { on, rerender } = setup();
  createThread(on.comments, {
    id: 'gone',
    commentId: 'gone-1',
    authorId: me,
    body: 'Old',
    anchor: [1, 0, 1],
    quote: 'the old sentence',
  });
  rerender();
  const section = screen.getByRole('region', { name: 'Text no longer in the document' });
  expect(within(section).getByText('“the old sentence”')).toBeDefined();
});

test('someone else’s new thread never moves focus or scrolls', () => {
  const { on, rerender } = setup();
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const field = screen.getAllByRole('button', { name: 'Reply…' })[0];
  if (field === undefined) throw new Error('no reply field');
  fireEvent.click(field);
  const reply = screen.getByRole('textbox', { name: 'Reply' });
  act(() => {
    reply.focus();
  });
  fireEvent.change(reply, { target: { value: 'Half' } });
  on.comment('Hello', 'b');
  rerender();
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(document.activeElement).toBe(reply);
  expect(scroll).not.toHaveBeenCalled();
});

test('the composer shows as a card', () => {
  const { on } = setup();
  render(
    <UiStoreContext value={createUiStore()}>
      <CommentsMargin
        editor={on.editor}
        arranged={{ open: [], detached: [], waiting: [], resolved: [] }}
        people={new Map()}
        rights={commentRights({
          role: 'commenter',
          trashed: false,
          userId: me,
          comments: {
            status: 'loaded',
            connection: { kind: 'connected', readOnly: false, synced: true, unsyncedChanges: 0 },
          },
        })}
        comments={on.comments}
        userId={me}
        selected={null}
        onSelect={() => undefined}
        onLeave={() => undefined}
        announce={() => undefined}
        composer={{ at: () => on.find('line'), content: <p>New comment here</p> }}
      />
    </UiStoreContext>,
  );
  expect(screen.getByText('New comment here').closest('.comments-margin-card')).not.toBeNull();
});

test('the composer card is level with its text, wherever edits move that', async () => {
  const { on } = setup();
  // Its paragraph is 300 down, and a line further for each character before it.
  vi.spyOn(on.editor.view, 'coordsAtPos').mockImplementation((pos) => {
    const top = 300 + 20 * (pos - 1);
    return { top, bottom: top + 20, left: 0, right: 0 };
  });
  render(
    <UiStoreContext value={createUiStore()}>
      <CommentsMargin
        editor={on.editor}
        arranged={{ open: [], detached: [], waiting: [], resolved: [] }}
        people={new Map()}
        rights={commentRights({
          role: 'commenter',
          trashed: false,
          userId: me,
          comments: {
            status: 'loaded',
            connection: { kind: 'connected', readOnly: false, synced: true, unsyncedChanges: 0 },
          },
        })}
        comments={on.comments}
        userId={me}
        selected={null}
        onSelect={() => undefined}
        onLeave={() => undefined}
        announce={() => undefined}
        composer={{ at: () => on.find('First'), content: <p>New comment here</p> }}
      />
    </UiStoreContext>,
  );
  const card = screen.getByText('New comment here').closest<HTMLElement>('.comments-margin-card');
  expect(card?.style.top).toBe('300px');
  on.editor.commands.insertContentAt(1, 'ab');
  await act(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      }),
  );
  expect(card?.style.top).toBe('340px');
});
