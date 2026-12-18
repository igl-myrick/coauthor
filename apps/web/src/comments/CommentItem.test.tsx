import { createThread, readThreads, type Comment } from '@coauthor/editor/comments';
import type { Uuid } from '@coauthor/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import type { AvatarPerson } from '../people/Avatar';
import { createUiStore, UiStoreContext } from '../ui-store';
import { CommentItem } from './CommentItem';
import { commentRights } from './comment-rights';

const ana = '00000000-0000-7000-8000-00000000000a' as Uuid;
const ben = '00000000-0000-7000-8000-00000000000b' as Uuid;
const anaPerson: AvatarPerson = { id: ana, displayName: 'Ana', avatarUrl: null };

function setup({
  me = ana,
  body = 'First line\nSecond line',
  person = anaPerson,
  role = 'commenter' as const,
  edit,
}: {
  me?: Uuid;
  body?: string;
  person?: AvatarPerson | null;
  role?: 'commenter' | 'viewer';
  edit?: (comment: Comment) => Comment;
} = {}) {
  const doc = new Y.Doc();
  createThread(doc, {
    id: 't',
    commentId: 'c',
    authorId: ana,
    body,
    anchor: [1, 0, 1],
    quote: 'q',
  });
  const read = () => readThreads(doc)[0]?.comments[0] as Comment;
  const announce = vi.fn();
  const rights = commentRights({
    role,
    trashed: false,
    userId: me,
    comments: {
      status: 'loaded',
      connection: { kind: 'connected', readOnly: false, synced: true, unsyncedChanges: 0 },
    },
  });
  const store = createUiStore();
  const ui = () => (
    <UiStoreContext value={store}>
      <CommentItem
        comment={edit === undefined ? read() : edit(read())}
        person={person}
        rights={rights}
        threadId="t"
        comments={doc}
        announce={announce}
      />
    </UiStoreContext>
  );
  const view = render(ui());
  return { doc, read, announce, rerender: () => view.rerender(ui()) };
}

test('shows the author, the time and the text with its line breaks', () => {
  setup();
  expect(screen.getByText('Ana')).toBeDefined();
  expect(screen.getByText('now')).toBeDefined();
  const text = screen.getByText(/First line/);
  expect(text.textContent).toBe('First line\nSecond line');
  expect(screen.queryByText('Edited')).toBeNull();
});

test('says Edited when it was', () => {
  setup({ edit: (comment) => ({ ...comment, editedAt: comment.createdAt }) });
  expect(screen.getByText('Edited')).toBeDefined();
});

test('without a profile the author is Unknown user', () => {
  setup({ person: null });
  expect(screen.getByText('Unknown user')).toBeDefined();
});

test('a deleted comment says so, with no menu', () => {
  setup({ edit: (comment) => ({ ...comment, deleted: true, body: '' }) });
  expect(screen.getByText('Comment deleted')).toBeDefined();
  expect(screen.queryByRole('button', { name: /More/ })).toBeNull();
});

test('only the author has Edit and Delete', () => {
  setup({ me: ben });
  expect(screen.queryByRole('button', { name: /More/ })).toBeNull();
});

test('a viewer has no menu, even on their own comment', () => {
  setup({ role: 'viewer' });
  expect(screen.queryByRole('button', { name: /More/ })).toBeNull();
});

test('Delete asks first, then deletes and announces it', () => {
  const { doc, read, announce } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'More for this comment' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Delete this comment?' });
  expect(read().deleted).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  // Its only comment: the thread is hidden now.
  expect(readThreads(doc)).toEqual([]);
  expect(announce).toHaveBeenCalledWith('Comment deleted');
});

test('Edit swaps the text for a composer, and saves', () => {
  const { read, rerender, announce } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'More for this comment' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit comment' });
  expect(field.value).toBe('First line\nSecond line');
  fireEvent.change(field, { target: { value: 'Better' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  rerender();
  expect(read().body).toBe('Better');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(announce).toHaveBeenCalledWith('Comment edited');
});
