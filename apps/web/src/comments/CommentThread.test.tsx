import { addReply, createThread, readThreads, resolveThread } from '@coauthor/editor/comments';
import type { Role, Uuid } from '@coauthor/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import type { AvatarPerson } from '../people/Avatar';
import { createUiStore, UiStoreContext } from '../ui-store';
import { CommentThread } from './CommentThread';
import { commentRights } from './comment-rights';

const ana = '00000000-0000-7000-8000-00000000000a' as Uuid;
const ben = '00000000-0000-7000-8000-00000000000b' as Uuid;
const people = new Map<string, AvatarPerson | null>([
  [ana, { id: ana, displayName: 'Ana', avatarUrl: null }],
  [ben, { id: ben, displayName: 'Ben', avatarUrl: null }],
]);

function setup({
  me = ana,
  role = 'commenter',
  kind = 'placed',
  resolved = false,
}: {
  me?: Uuid;
  role?: Role;
  kind?: 'placed' | 'detached' | 'waiting' | 'resolved';
  resolved?: boolean;
} = {}) {
  const doc = new Y.Doc();
  createThread(doc, {
    id: 't',
    commentId: 'c1',
    authorId: ana,
    body: 'Is this the word?',
    anchor: [1, 0, 1],
    quote: 'brave',
  });
  if (resolved) resolveThread(doc, 't', ben);
  const read = () => readThreads(doc)[0];
  const announce = vi.fn();
  const onLeave = vi.fn();
  const onSelect = vi.fn();
  const rights = commentRights({
    role,
    userId: me,
    write: role !== 'viewer',
  });
  const ui = () => {
    const thread = read();
    if (thread === undefined) throw new Error('no thread');
    return (
      <UiStoreContext value={store}>
        <CommentThread
          thread={thread}
          people={people}
          rights={rights}
          comments={doc}
          userId={me}
          selected={false}
          onSelect={onSelect}
          onLeave={onLeave}
          announce={announce}
          kind={kind}
        />
      </UiStoreContext>
    );
  };
  const store = createUiStore();
  const view = render(ui());
  return { doc, read, announce, onLeave, onSelect, store, rerender: () => view.rerender(ui()) };
}

/** Opens the reply field and gives its text box. */
function openReply(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Reply…' }));
  return screen.getByRole('textbox', { name: 'Reply' });
}

test('is an article named by its author and quote', () => {
  setup();
  expect(screen.getByRole('article', { name: 'Ana on “brave”' })).toBeDefined();
});

test('a viewer sees the thread without a single control', () => {
  setup({ role: 'viewer' });
  expect(screen.getByText('Is this the word?')).toBeDefined();
  expect(screen.queryAllByRole('button')).toEqual([]);
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('a reply is added and announced', () => {
  const { read, announce, rerender } = setup({ me: ben });
  fireEvent.change(openReply(), { target: { value: 'Yes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  rerender();
  expect(read()?.comments.map(({ body }) => body)).toEqual(['Is this the word?', 'Yes']);
  expect(screen.getByText('Yes')).toBeDefined();
  expect(announce).toHaveBeenCalledWith('Reply posted');
});

test('a reply to a resolved thread reopens it', () => {
  const { read } = setup({ me: ben, role: 'editor', resolved: true, kind: 'resolved' });
  fireEvent.change(openReply(), { target: { value: 'More' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  expect(read()?.resolved).toBeNull();
});

test('Resolve resolves and Reopen reopens, each announced', () => {
  const { read, announce, rerender } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  expect(read()?.resolved).not.toBeNull();
  expect(announce).toHaveBeenCalledWith('Thread resolved');
  rerender();
  fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
  expect(read()?.resolved).toBeNull();
  expect(announce).toHaveBeenCalledWith('Thread reopened');
});

test('a commenter may resolve their own thread, not another’s; an editor may', () => {
  setup({ me: ben });
  expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull();
});

test('an editor resolves anyone’s thread', () => {
  setup({ me: ben, role: 'editor' });
  expect(screen.getByRole('button', { name: 'Resolve' })).toBeDefined();
});

test('a detached thread shows its quote and can still be answered and resolved', () => {
  setup({ kind: 'detached' });
  const thread = screen.getByRole('article');
  expect(within(thread).getByText('“brave”')).toBeDefined();
  expect(within(thread).getByRole('button', { name: 'Reply…' })).toBeDefined();
  expect(within(thread).getByRole('button', { name: 'Resolve' })).toBeDefined();
});

test('a deleted comment says so while others remain', () => {
  const { doc, rerender } = setup();
  addReply(doc, 't', { id: 'c2', authorId: ben, body: 'Yes' });
  const list = doc.getMap('threads').get('t') as Y.Map<unknown>;
  const first = (list.get('comments') as Y.Array<Y.Map<unknown>>).get(0);
  doc.transact(() => {
    first.set('deletedAt', '2026-12-17T00:00:00.000Z');
    first.set('body', '');
  });
  rerender();
  expect(screen.getByText('Comment deleted')).toBeDefined();
});

test('Escape inside leaves the thread; a click selects it', () => {
  const { onLeave, onSelect } = setup();
  fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' });
  expect(onLeave).toHaveBeenCalled();
  fireEvent.click(screen.getByText('Is this the word?'));
  expect(onSelect).toHaveBeenCalled();
});

test('the reply field opens into the composer, and Cancel closes it', () => {
  const { store } = setup({ me: ben });
  expect(screen.queryByRole('textbox')).toBeNull();
  const field = screen.getByRole('button', { name: 'Reply…' });
  fireEvent.click(field);
  const text = screen.getByRole('textbox', { name: 'Reply' });
  expect(document.activeElement).toBe(text);
  fireEvent.change(text, { target: { value: 'Half' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(store.getState().comments.drafts['reply:t']).toBeUndefined();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reply…' }));
});

test('a reply being written stays open', () => {
  const { store, rerender } = setup({ me: ben });
  act(() => {
    store.getState().setDraft('reply:t', 'Started elsewhere');
  });
  rerender();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Reply' }).value).toBe(
    'Started elsewhere',
  );
});

test('Escape in the reply closes it and keeps focus in the thread', () => {
  const { onLeave } = setup({ me: ben });
  const text = openReply();
  fireEvent.keyDown(text, { key: 'Escape' });
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(onLeave).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reply…' }));
});

test('posting a reply closes the field and keeps focus in the thread', () => {
  const { rerender } = setup({ me: ben });
  fireEvent.change(openReply(), { target: { value: 'Yes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  rerender();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reply…' }));
});

test('a reply of only spaces counts as empty: the field stays closed', () => {
  const { store, rerender } = setup({ me: ben });
  act(() => {
    store.getState().setDraft('reply:t', '   ');
  });
  rerender();
  expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Reply…' })).toBeDefined();
});

test('Escape in a comment’s menu or its confirmation doesn’t leave the thread', () => {
  const { onLeave } = setup();
  const more = screen.getByRole('button', { name: 'More for this comment' });
  fireEvent.click(more);
  fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Edit' }), { key: 'Escape' });
  fireEvent.click(more);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
  const cancel = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' });
  expect(fireEvent.keyDown(cancel, { key: 'Escape' })).toBe(true);
  expect(onLeave).not.toHaveBeenCalled();
  fireEvent.keyDown(more, { key: 'Escape' });
  expect(onLeave).toHaveBeenCalledOnce();
});

test('saving or cancelling an edit returns focus to the comment’s menu button', () => {
  const { rerender } = setup();
  for (const [keys, text] of [
    [{ key: 'Escape' }, 'Is this the word?'],
    [{ key: 'Enter', ctrlKey: true }, 'Is that the word?'],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name: 'More for this comment' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    const edit = screen.getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(edit, { target: { value: 'Is that the word?' } });
    fireEvent.keyDown(edit, keys);
    rerender();
    expect(screen.getByText(text)).toBeDefined();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'More for this comment' }),
    );
  }
});
