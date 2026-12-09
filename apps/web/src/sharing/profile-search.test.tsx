import { uuidv7 } from '@coauthor/shared';
import { act, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { renderWithContext } from '../test/render-with-context';
import { profileSearchKey, useProfileSearch } from './profile-search';

const userId = uuidv7();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Probe() {
  const [text, setText] = useState('');
  const search = useProfileSearch(userId, text);
  return (
    <>
      <input
        aria-label="q"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      <p data-testid="availability">{search.availability}</p>
      <p data-testid="status">{search.status}</p>
      <pre data-testid="results">{JSON.stringify(search.results)}</pre>
    </>
  );
}

async function setup(supabase = fakeSupabase()) {
  const view = await renderWithContext(() => <Probe />, supabase);
  vi.useFakeTimers();
  return view;
}

const type = (value: string) => {
  fireEvent.change(screen.getByLabelText('q'), { target: { value } });
};

// TanStack Query hands results to React on a zero-delay timer, so every advance also runs
// the timers it schedules.
const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

test('searches the trimmed text after 250 ms, once', async () => {
  const { supabase } = await setup();
  supabase.rpc.mockResolvedValue({ data: [], error: null } as never);
  type('  ana ');
  await advance(249);
  expect(supabase.rpc).not.toHaveBeenCalled();
  await advance(1);
  expect(supabase.rpc).toHaveBeenCalledTimes(1);
  expect(supabase.rpc).toHaveBeenCalledWith('search_profiles', { p_query: 'ana' });
});

test('text cleared before the debounce never searches', async () => {
  const { supabase } = await setup();
  type('an');
  await advance(100);
  type('');
  await advance(1000);
  expect(supabase.rpc).not.toHaveBeenCalled();
  expect(screen.getByTestId('status').textContent).toBe('idle');
});

test('maps rows to camelCase', async () => {
  const { supabase } = await setup();
  const id = uuidv7();
  supabase.rpc.mockResolvedValue({
    data: [{ id, display_name: 'Ana', email: 'ana@x.io', avatar_url: null }],
    error: null,
  } as never);
  type('ana');
  await advance(250);
  expect(screen.getByTestId('status').textContent).toBe('success');
  expect(JSON.parse(screen.getByTestId('results').textContent ?? '')).toEqual([
    { id, displayName: 'Ana', email: 'ana@x.io', avatarUrl: null },
  ]);
});

test('an error is status error, without retrying', async () => {
  const { supabase } = await setup();
  supabase.rpc.mockResolvedValue({ data: null, error: new Error('x') } as never);
  type('ana');
  await advance(250);
  await advance(10_000);
  expect(screen.getByTestId('status').textContent).toBe('error');
  expect(supabase.rpc).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('results').textContent).toBe('[]');
});

test('offline does not search', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { supabase } = await setup();
  type('ana');
  await advance(1000);
  expect(screen.getByTestId('availability').textContent).toBe('offline');
  expect(screen.getByTestId('status').textContent).toBe('idle');
  expect(supabase.rpc).not.toHaveBeenCalled();
});

test('no session does not search', async () => {
  const { supabase, sessionStatus } = await setup();
  act(() => {
    sessionStatus.setState({ hasSession: false });
  });
  type('ana');
  await advance(1000);
  expect(screen.getByTestId('availability').textContent).toBe('no_session');
  expect(supabase.rpc).not.toHaveBeenCalled();
});

test('the key holds the user', () => {
  expect(profileSearchKey(userId, 'a')).toEqual(['search_profiles', userId, 'a']);
});
