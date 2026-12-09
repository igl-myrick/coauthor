import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { putDocument } from '../test/seed';
import { DocumentScreen } from './DocumentScreen';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

test('the page shows skeleton lines while the content loads', async () => {
  const document = await putDocument(db);
  render(<DocumentScreen db={db} document={document} role="owner" />);
  const page = screen.getByRole('article');
  expect(page.getAttribute('aria-busy')).toBe('true');
  expect(screen.queryByRole('textbox', { name: 'Notes' })).toBeNull();
  expect(await screen.findByRole('textbox', { name: 'Notes' })).toBeDefined();
  expect(page.getAttribute('aria-busy')).toBe('false');
});

test('a failed load says so on the page', async () => {
  const document = await putDocument(db);
  db.close();
  render(<DocumentScreen db={db} document={document} role="owner" />);
  expect(
    await screen.findByText(
      "This document couldn't be opened on this device. Reload to try again.",
    ),
  ).toBeDefined();
});
