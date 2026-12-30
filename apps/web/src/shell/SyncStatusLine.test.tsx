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
  return renderWithContext(
    () => <SyncStatusLine collapsed={collapsed} />,
    fakeSupabase(),
    syncStatus,
  );
}

/** The line, and the status that drives it. */
async function renderStatus(collapsed = false) {
  const syncStatus = fakeSyncStatus();
  await renderLine(collapsed, syncStatus);
  return syncStatus;
}

const region = () => screen.getByRole('status');
const wrapper = () => region().parentElement;
const toggle = () => screen.queryByRole('button', { name: 'Sync status' });
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

test('names the state in words, with the tone for its icon', async () => {
  const syncStatus = await renderStatus();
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
  const syncStatus = await renderStatus();
  act(() => {
    syncStatus.set('syncing');
  });
  await pass(600);
  expect(region().textContent).toBe('All changes synced');
  // The same status again doesn't start the second over.
  act(() => {
    syncStatus.set('syncing');
  });
  await pass(400);
  expect(region().textContent).toBe('Syncing…');

  // A round trip shorter than that never shows.
  act(() => {
    syncStatus.set('synced');
  });
  act(() => {
    syncStatus.set('syncing');
  });
  await pass(999);
  act(() => {
    syncStatus.set('synced');
  });
  await pass(1000);
  expect(region().textContent).toBe('All changes synced');
});

test('"Syncing…" waits a second when the line starts with it', async () => {
  vi.useFakeTimers();
  const syncStatus = fakeSyncStatus();
  syncStatus.set('syncing');
  await renderLine(true, syncStatus);

  expect(region().textContent).toBe('');
  expect(toggle()).toBeNull();
  await pass(1000);
  expect(region().textContent).toBe('Syncing…');
  expect(toggle()).not.toBeNull();
});

/** A rail that says "All changes synced" while a change waits, with `readNow` as given. */
async function renderSyncing(readNow: () => Promise<boolean>) {
  vi.useFakeTimers();
  const syncStatus = fakeSyncStatus();
  syncStatus.readNow = vi.fn(readNow);
  const view = await renderLine(false, syncStatus);
  act(() => {
    syncStatus.set('syncing');
  });
  return { syncStatus, view };
}

test('a change finished within the second never shows, though no regular read saw it', async () => {
  const said: (string | null)[] = [];
  const { syncStatus } = await renderSyncing(() => {
    syncStatus.set('synced');
    return Promise.resolve(true);
  });
  const observer = new MutationObserver(() => said.push(region().textContent));
  observer.observe(region(), { subtree: true, childList: true, characterData: true });

  await pass(5000);

  expect(syncStatus.readNow).toHaveBeenCalledTimes(1);
  expect(region().textContent).toBe('All changes synced');
  expect(said).toEqual([]);
  observer.disconnect();
});

test('"Syncing…" waits for the read, and shows when the change still waits', async () => {
  let done: (value: boolean) => void = () => undefined;
  await renderSyncing(() => new Promise((resolve) => (done = resolve)));
  await pass(1500);
  expect(region().textContent).toBe('All changes synced');

  done(true);
  await pass(0);

  expect(region().textContent).toBe('Syncing…');
});

test('a read that hangs for a second, or rejects, shows "Syncing…" anyway', async () => {
  const { syncStatus } = await renderSyncing(() => new Promise(() => undefined));
  await pass(1999);
  expect(region().textContent).toBe('All changes synced');
  await pass(1);
  expect(region().textContent).toBe('Syncing…');

  act(() => {
    syncStatus.set('synced');
  });
  syncStatus.readNow = () => Promise.reject(new Error('broken'));
  act(() => {
    syncStatus.set('syncing');
  });
  await pass(1000);
  expect(region().textContent).toBe('Syncing…');
});

test('nothing shows once the status is stopped', async () => {
  await renderSyncing(() => Promise.resolve(false));
  await pass(5000);
  expect(region().textContent).toBe('All changes synced');
});

test('nothing shows for a status that changed during the read', async () => {
  let done: (value: boolean) => void = () => undefined;
  const { syncStatus } = await renderSyncing(() => new Promise((resolve) => (done = resolve)));
  await pass(1000);
  act(() => {
    syncStatus.set('offline');
  });

  done(true);
  await pass(5000);

  expect(region().textContent).toBe('Offline · changes saved on this device');
});

test('an answer from before the status changed says nothing about the change after it', async () => {
  const answers: ((value: boolean) => void)[] = [];
  const { syncStatus } = await renderSyncing(() => new Promise((resolve) => answers.push(resolve)));
  await pass(1000);
  act(() => {
    syncStatus.set('synced');
  });
  act(() => {
    syncStatus.set('syncing');
  });

  answers[0]?.(true);
  await pass(999);

  expect(answers).toHaveLength(1);
  expect(region().textContent).toBe('All changes synced');
});

test('nothing is read or shown after unmounting', async () => {
  let done: (value: boolean) => void = () => undefined;
  const { syncStatus, view } = await renderSyncing(
    () => new Promise((resolve) => (done = resolve)),
  );
  await pass(1000);
  const error = vi.spyOn(console, 'error');
  const line = region();

  view.unmount();
  done(true);
  await vi.advanceTimersByTimeAsync(5000);

  expect(syncStatus.readNow).toHaveBeenCalledTimes(1);
  expect(line.textContent).not.toContain('Syncing…');
  expect(vi.getTimerCount()).toBe(0);
  expect(error).not.toHaveBeenCalled();
  error.mockRestore();
});

test('a warning shows at once', async () => {
  const syncStatus = await renderStatus();
  act(() => {
    syncStatus.set('offline');
  });
  expect(region().textContent).toBe('Offline · changes saved on this device');
});

test("after the sign-in notice, the words from before it don't come back", async () => {
  vi.useFakeTimers();
  const syncStatus = await renderStatus();
  act(() => {
    syncStatus.set('signed-out');
  });
  expect(region().textContent).toContain('Your sign-in has ended');

  act(() => {
    syncStatus.set('syncing');
  });
  expect(region().textContent).toBe('');
  await pass(1000);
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
  const syncStatus = await renderStatus(true);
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
