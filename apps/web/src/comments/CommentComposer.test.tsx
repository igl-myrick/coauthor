import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { createUiStore, UiStoreContext, type UiStore } from '../ui-store';
import { CommentComposer } from './CommentComposer';

function renderComposer(store: UiStore = createUiStore(), onSubmit = vi.fn(() => true)) {
  const onCancel = vi.fn();
  const view = render(
    <UiStoreContext value={store}>
      <CommentComposer
        label="Comment"
        draftKey="new"
        submitLabel="Comment"
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    </UiStoreContext>,
  );
  return {
    ...view,
    store,
    onSubmit,
    onCancel,
    field: screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment' }),
  };
}

test('posts with the button and clears the draft', () => {
  const { field, onSubmit, store } = renderComposer();
  fireEvent.change(field, { target: { value: '  Is this right?  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
  expect(onSubmit).toHaveBeenCalledWith('Is this right?');
  expect(store.getState().comments.drafts).toEqual({});
});

test('posts with Ctrl+Enter or Cmd+Enter', () => {
  const { field, onSubmit } = renderComposer();
  fireEvent.change(field, { target: { value: 'One' } });
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
  fireEvent.change(field, { target: { value: 'Two' } });
  fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
  expect(onSubmit.mock.calls).toEqual([['One'], ['Two']]);
});

test('a refused post keeps the draft', () => {
  const { field, store } = renderComposer(
    createUiStore(),
    vi.fn(() => false),
  );
  fireEvent.change(field, { target: { value: 'Kept' } });
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
  expect(store.getState().comments.drafts).toEqual({ new: 'Kept' });
});

test('blank text cannot be posted', () => {
  const { field } = renderComposer();
  fireEvent.change(field, { target: { value: '   ' } });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Comment' }).disabled).toBe(true);
});

test('Escape and Cancel cancel, and clear the draft', () => {
  const { field, onCancel, store } = renderComposer();
  fireEvent.change(field, { target: { value: 'Gone' } });
  fireEvent.keyDown(field, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).toHaveBeenCalledTimes(2);
  expect(store.getState().comments.drafts).toEqual({});
});

test('the draft outlives the composer', () => {
  const store = createUiStore();
  const first = renderComposer(store);
  fireEvent.change(first.field, { target: { value: 'Half done' } });
  first.unmount();
  const second = renderComposer(store);
  expect(second.field.value).toBe('Half done');
});
