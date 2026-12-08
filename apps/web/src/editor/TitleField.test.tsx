import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { testDatabase } from '../test/render-app';
import { RENAME_DELAY_MS, TitleField } from './TitleField';

let db: LocalDatabase;
let documentId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
  documentId = await createDocument(db, { title: '' });
});

afterEach(async () => {
  await db.delete();
});

const input = () => screen.getByRole('textbox', { name: 'Title' });
const storedTitle = async () => (await db.documents.get(documentId))?.title;
const updates = async () =>
  (await db.outbox.toArray()).filter((entry) => entry.op === 'document.update');

function renderField(props: { title?: string; editable?: boolean; onEnter?: () => void } = {}) {
  return render(
    <TitleField
      db={db}
      documentId={documentId}
      title={props.title ?? ''}
      editable={props.editable ?? true}
      onEnter={props.onEnter}
    />,
  );
}

function typeKeys(text: string) {
  for (let i = 1; i <= text.length; i++) {
    fireEvent.change(input(), { target: { value: text.slice(0, i) } });
  }
}

test('is an input named Title with the placeholder and the limit', () => {
  renderField({ title: 'Plan' });
  expect(input().getAttribute('placeholder')).toBe('Untitled document');
  expect(input().getAttribute('maxlength')).toBe('500');
  expect((input() as HTMLInputElement).value).toBe('Plan');
});

test('renames once, after a pause in typing', async () => {
  // Real timers: fake ones stall fake-indexeddb.
  renderField();
  input().focus();
  typeKeys('Plan');

  await new Promise((resolve) => setTimeout(resolve, RENAME_DELAY_MS - 200));
  expect(await storedTitle()).toBe('');

  await waitFor(async () => {
    expect(await storedTitle()).toBe('Plan');
  });
  expect(await updates()).toHaveLength(1);
});

test('blur renames at once', async () => {
  renderField();
  input().focus();
  typeKeys('Notes');
  fireEvent.blur(input());
  await waitFor(async () => {
    expect(await storedTitle()).toBe('Notes');
  });
});

test('Enter renames at once and calls onEnter', async () => {
  const onEnter = vi.fn();
  renderField({ onEnter });
  input().focus();
  typeKeys('Notes');
  fireEvent.keyDown(input(), { key: 'Enter' });
  expect(onEnter).toHaveBeenCalledTimes(1);
  await waitFor(async () => {
    expect(await storedTitle()).toBe('Notes');
  });
});

test('leaving before the delay still renames', async () => {
  const { unmount } = renderField();
  input().focus();
  typeKeys('Quick');
  unmount();
  await waitFor(
    async () => {
      expect(await storedTitle()).toBe('Quick');
    },
    { timeout: RENAME_DELAY_MS / 2 },
  );
});

test('a pulled rename shows when not focused and waits while typing', () => {
  const { rerender } = renderField({ title: 'Old' });
  rerender(<TitleField db={db} documentId={documentId} title="Pulled" editable />);
  expect((input() as HTMLInputElement).value).toBe('Pulled');

  input().focus();
  typeKeys('Mine');
  rerender(<TitleField db={db} documentId={documentId} title="Pulled again" editable />);
  expect((input() as HTMLInputElement).value).toBe('Mine');
});

test('a pasted title longer than 500 characters is stored as 500', async () => {
  renderField();
  input().focus();
  fireEvent.change(input(), { target: { value: 'x'.repeat(600) } });
  expect((input() as HTMLInputElement).value).toHaveLength(500);
  fireEvent.blur(input());
  await waitFor(async () => {
    expect(await storedTitle()).toHaveLength(500);
  });
});

test('read-only shows the display title as a heading', () => {
  renderField({ title: '', editable: false });
  expect(screen.getByRole('heading', { level: 1, name: 'Untitled document' })).toBeDefined();
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('after blur the field shows a rename pulled while it was focused', async () => {
  const { rerender } = renderField();
  input().focus();
  typeKeys('Plan');
  await waitFor(async () => {
    expect(await storedTitle()).toBe('Plan');
  });
  rerender(<TitleField db={db} documentId={documentId} title="Plan" editable />);
  rerender(<TitleField db={db} documentId={documentId} title="Other" editable />);
  expect((input() as HTMLInputElement).value).toBe('Plan');

  fireEvent.blur(input());

  expect((input() as HTMLInputElement).value).toBe('Other');
});

test('Enter while composing text does not leave the field', () => {
  const onEnter = vi.fn();
  renderField({ onEnter });
  input().focus();
  typeKeys('にほん');
  fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
  expect(onEnter).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input());
});

test('losing edit rights while typing drops the waiting rename', async () => {
  const { rerender } = renderField({ title: 'Old' });
  input().focus();
  typeKeys('Mine');
  rerender(<TitleField db={db} documentId={documentId} title="Old" editable={false} />);
  await new Promise((resolve) => setTimeout(resolve, RENAME_DELAY_MS + 100));
  expect(await storedTitle()).toBe('');
  expect(await updates()).toHaveLength(0);

  rerender(<TitleField db={db} documentId={documentId} title="Pulled" editable />);
  expect((input() as HTMLInputElement).value).toBe('Pulled');
});
