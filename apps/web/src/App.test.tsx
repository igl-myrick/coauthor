import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { App } from './App';
import { createQueryClient } from './query-client';
import { createAppRouter } from './router';

test('renders the placeholder route at /', async () => {
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });

  render(<App router={router} queryClient={createQueryClient()} />);

  expect(await screen.findByRole('heading', { level: 1, name: 'coauthor' })).toBeDefined();
});
