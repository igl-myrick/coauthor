import type { Anchor } from '@coauthor/editor/comments';
import { expect, test } from 'vitest';
import { createUiStore } from './ui-store';

const composer = { anchor: [1, 0, 3] as Anchor, quote: 'abc', quoteLength: 3 };

test('comment drafts are kept until cleared, one by one or all at once', () => {
  const store = createUiStore();
  store.getState().setDraft('new', 'Hello');
  store.getState().setDraft('reply:t', 'Yes');
  store.getState().setDraft('new', null);
  expect(store.getState().comments.drafts).toEqual({ 'reply:t': 'Yes' });
  store.getState().setComments({ panelOpen: true, composer });
  store.getState().resetComments();
  expect(store.getState().comments).toEqual({
    panelOpen: false,
    panelView: 'open',
    composer: null,
    focusComposer: false,
    drafts: {},
  });
});

test('setComments changes only what it is given', () => {
  const store = createUiStore();
  store.getState().setDraft('new', 'Hi');
  store.getState().setComments({ panelView: 'resolved' });
  expect(store.getState().comments).toMatchObject({ panelView: 'resolved', drafts: { new: 'Hi' } });
});

test('an import notice is kept for its document until cleared', () => {
  const store = createUiStore();
  const id = '0190a000-0000-7000-8000-000000000001';
  store.getState().setImportNotice(id, ['image', 'table']);
  expect(store.getState().importNotices[id]).toEqual(['image', 'table']);
  store.getState().clearImportNotice(id);
  expect(store.getState().importNotices[id]).toBeUndefined();
});

test('one import at a time', () => {
  const store = createUiStore();
  expect(store.getState().startImportingDocument()).toBe(true);
  expect(store.getState().startImportingDocument()).toBe(false);
  store.getState().finishImportingDocument();
  expect(store.getState().startImportingDocument()).toBe(true);
});
