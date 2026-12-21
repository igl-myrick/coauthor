import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test } from 'vitest';
import { UiStoreProvider } from '../UiStoreProvider';
import { createUiStore } from '../ui-store';
import { useClearImportNotice } from './use-clear-import-notice';

const ID = '0190a000-0000-7000-8000-000000000001';

function wrapperFor(store: ReturnType<typeof createUiStore>) {
  return ({ children }: { children: ReactNode }) => (
    <UiStoreProvider store={store}>{children}</UiStoreProvider>
  );
}

function setup() {
  const store = createUiStore();
  store.getState().setImportNotice(ID, ['image']);
  return { store, ...renderHook(() => useClearImportNotice(ID), { wrapper: wrapperFor(store) }) };
}

test('leaving the document clears its import notice', async () => {
  const { store, unmount } = setup();
  expect(store.getState().importNotices[ID]).toEqual(['image']);
  unmount();
  await waitFor(() => {
    expect(store.getState().importNotices[ID]).toBeUndefined();
  });
});

test('an unmount and mount at once, as StrictMode does, keep it', async () => {
  const { store, unmount } = setup();
  unmount();
  renderHook(() => useClearImportNotice(ID), { wrapper: wrapperFor(store) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(store.getState().importNotices[ID]).toEqual(['image']);
});
