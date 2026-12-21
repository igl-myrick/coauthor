import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { testDatabase } from '../test/render-app';
import { AllowCopies } from './AllowCopies';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

const checkbox = () =>
  screen.getByRole<HTMLInputElement>('checkbox', { name: 'Let people with access make a copy' });

test('says what it does and what it does not', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  render(<AllowCopies db={db} documentId={id} allowCopies />);
  const describedBy = checkbox().getAttribute('aria-describedby');
  expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
    'This only removes "Make a copy". Anyone who can open the document can still copy its text.',
  );
});

test('shows the setting', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const view = render(<AllowCopies db={db} documentId={id} allowCopies />);
  expect(checkbox().checked).toBe(true);
  view.rerender(<AllowCopies db={db} documentId={id} allowCopies={false} />);
  expect(checkbox().checked).toBe(false);
});

test('turning it off writes the setting', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  render(<AllowCopies db={db} documentId={id} allowCopies />);
  fireEvent.click(checkbox());
  await waitFor(async () => {
    expect((await db.documents.get(id))?.allowCopies).toBe(false);
  });
});
