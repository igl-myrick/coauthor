import { uuidv7 } from '@coauthor/shared';
import { act, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { fakeSyncStatus } from '../test/fake-sync-status';
import { renderWithContext } from '../test/render-with-context';
import { SyncStatusLine } from './SyncStatusLine';

afterEach(() => {
  vi.useRealTimers();
});

async function renderLine(collapsed = false, syncStatus = fakeSyncStatus()) {
  await renderWithContext(
    () => <SyncStatusLine collapsed={collapsed} />,
    fakeSupabase(),
    syncStatus,
  );
  return syncStatus;
}

const region = () => screen.getByRole('status');
const wrapper = () => region().parentElement;
const toggle = () => screen.queryByRole('button', { name: 'Sync status' });
const pass = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

test('names the state in words, with the tone for its icon', async () => {
  const syncStatus = await renderLine();
  expect(region().textContent).toBe('All changes synced');
  expect(wrapper()?.dataset.tone).toBe('success');
  expect(region().querySelector('svg')).not.toBeNull();

  act(() => {
    syncStatus.set('unreachable', [uuidv7()]);
  });
  expect(region().textContent).toBe("Can't reach the server · 1 document waiting");
  expect(wrapper()?.dataset.tone).toBe('warning');
});

test('"Syncing…" waits a second, from synced and from nothing', async () => {
  vi.useFakeTimers();
  const syncStatus = await renderLine();
  act(() => {
    syncStatus.set('syncing');
  });
  pass(600);
  expect(region().textContent).toBe('All changes synced');
  // The same status again doesn't start the second over.
  act(() => {
    syncStatus.set('syncing');
  });
  pass(400);
  expect(region().textContent).toBe('Syncing…');

  // A round trip shorter than that never shows.
  act(() => {
    syncStatus.set('synced');
  });
  act(() => {
    syncStatus.set('syncing');
  });
  pass(999);
  act(() => {
    syncStatus.set('synced');
  });
  pass(1000);
  expect(region().textContent).toBe('All changes synced');
});

test('"Syncing…" waits a second when the line starts with it', async () => {
  vi.useFakeTimers();
  const syncStatus = fakeSyncStatus();
  syncStatus.set('syncing');
  await renderLine(true, syncStatus);

  expect(region().textContent).toBe('');
  expect(toggle()).toBeNull();
  pass(1000);
  expect(region().textContent).toBe('Syncing…');
  expect(toggle()).not.toBeNull();
});

test('a warning shows at once', async () => {
  const syncStatus = await renderLine();
  act(() => {
    syncStatus.set('offline');
  });
  expect(region().textContent).toBe('Offline · changes saved on this device');
});

test("after the sign-in notice, the words from before it don't come back", async () => {
  vi.useFakeTimers();
  const syncStatus = await renderLine();
  act(() => {
    syncStatus.set('signed-out');
  });
  expect(region().textContent).toContain('Your sign-in has ended');

  act(() => {
    syncStatus.set('syncing');
  });
  expect(region().textContent).toBe('');
  pass(1000);
  expect(region().textContent).toBe('Syncing…');
});

test('collapsed, a "Sync status" button outside the status region opens and closes the words', async () => {
  await renderLine(true);
  const button = screen.getByRole('button', { name: 'Sync status' });
  expect(region().contains(button)).toBe(false);
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(wrapper()?.dataset.expanded).toBe('false');
  expect(region().textContent).toBe('All changes synced');

  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(wrapper()?.dataset.expanded).toBe('true');
  expect(region().textContent).toBe('All changes synced');

  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('false');
});

test('words pressed open are closed again after the rail was expanded', async () => {
  function Line() {
    const [collapsed, setCollapsed] = useState(true);
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setCollapsed((value) => !value);
          }}
        >
          Toggle rail
        </button>
        <SyncStatusLine collapsed={collapsed} />
      </>
    );
  }
  await renderWithContext(() => <Line />);
  fireEvent.click(screen.getByRole('button', { name: 'Sync status' }));

  fireEvent.click(screen.getByRole('button', { name: 'Toggle rail' }));
  fireEvent.click(screen.getByRole('button', { name: 'Toggle rail' }));

  expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
  expect(wrapper()?.dataset.expanded).toBe('false');
});

test('words pressed open are closed again after the sign-in notice', async () => {
  const syncStatus = await renderLine(true);
  fireEvent.click(screen.getByRole('button', { name: 'Sync status' }));

  act(() => {
    syncStatus.set('signed-out');
  });
  act(() => {
    syncStatus.set('synced');
  });

  expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
  expect(wrapper()?.dataset.expanded).toBe('false');
});

test('expanded, there is no button', async () => {
  await renderLine(false);
  expect(region().textContent).toBe('All changes synced');
  expect(toggle()).toBeNull();
});
