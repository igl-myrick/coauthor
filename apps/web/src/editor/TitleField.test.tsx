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

test('is an input named Title with the placeholder', () => {
  renderField({ title: 'Plan' });
  expect(input().getAttribute('placeholder')).toBe('Untitled document');
  // Browsers count maxlength in UTF-16 units; the field cuts by the database's count instead.
  expect(input().hasAttribute('maxlength')).toBe(false);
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

// Right-to-left text and characters that could be read as markup.
const ARABIC = 'تقرير الربع الرابع';
const MIXED = 'تقرير Q4 2026';
// U+202E (right-to-left override) and U+2066–U+2069 (isolates) are invisible controls.
const CONTROLS = 'abc‮def⁦ghi⁩jkl';
const MARKUP = '<script>alert(1)</script> & <b>bold</b>';

test('the input and the heading take their direction from the title', () => {
  const { rerender } = renderField({ title: ARABIC });
  expect(input().getAttribute('dir')).toBe('auto');
  rerender(<TitleField db={db} documentId={documentId} title={ARABIC} editable={false} />);
  expect(screen.getByRole('heading', { level: 1 }).getAttribute('dir')).toBe('auto');
});

test.each([
  ['Arabic', ARABIC],
  ['Arabic mixed with Latin and digits', MIXED],
  ['direction control characters', CONTROLS],
  ['markup', MARKUP],
])('a title with %s is stored exactly as typed', async (_label, title) => {
  renderField();
  input().focus();
  fireEvent.change(input(), { target: { value: title } });
  fireEvent.blur(input());
  await waitFor(async () => {
    expect(await storedTitle()).toBe(title);
  });
});

test('a title that looks like markup is shown as text', () => {
  const { container } = renderField({ title: MARKUP, editable: false });
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(MARKUP);
  expect(container.querySelector('script, b')).toBeNull();
});

const FAMILY = '👨‍👩‍👧'; // 5 code points, one character
const value = () => (input() as HTMLInputElement).value;

test('300 emoji fit', async () => {
  renderField();
  input().focus();
  const emoji = '😀'.repeat(300);
  fireEvent.change(input(), { target: { value: emoji } });
  expect(value()).toBe(emoji);
  fireEvent.blur(input());
  await waitFor(async () => {
    expect(await storedTitle()).toBe(emoji);
  });
});

test('a pasted title over the limit keeps whole characters', () => {
  renderField();
  input().focus();
  fireEvent.change(input(), { target: { value: 'x'.repeat(497) + FAMILY } });
  expect(value()).toBe('x'.repeat(497));
});

test('a full title of emoji keeps every one', () => {
  const full = '😀'.repeat(500);
  renderField({ title: full });
  input().focus();
  fireEvent.change(input(), { target: { value: full + 'a' } });
  expect(value()).toBe(full);
});

test("doesn't cut while composing", () => {
  renderField();
  input().focus();
  fireEvent.compositionStart(input());
  fireEvent.change(input(), { target: { value: 'x'.repeat(510) } });
  expect(value()).toHaveLength(510);
});

test('cuts what composition confirmed', async () => {
  renderField();
  input().focus();
  fireEvent.compositionStart(input());
  fireEvent.change(input(), { target: { value: 'x'.repeat(510) } });
  fireEvent.compositionEnd(input());
  expect(value()).toBe('x'.repeat(500));
  fireEvent.blur(input());
  await waitFor(async () => {
    expect(await storedTitle()).toBe('x'.repeat(500));
  });
});

test('never stores more than the limit, even mid-composition', async () => {
  renderField();
  input().focus();
  fireEvent.compositionStart(input());
  fireEvent.change(input(), { target: { value: 'x'.repeat(510) } });
  fireEvent.blur(input());
  await waitFor(async () => {
    expect(await storedTitle()).toBe('x'.repeat(500));
  });
});

test('typing in the middle of a full title keeps its end', () => {
  const full = 'a'.repeat(250) + 'b'.repeat(250);
  renderField({ title: full });
  input().focus();
  fireEvent.change(input(), { target: { value: 'a'.repeat(250) + 'X' + 'b'.repeat(250) } });
  expect(value()).toBe(full);
  expect((input() as HTMLInputElement).selectionStart).toBe(250);
});

test('a paste in the middle keeps the end and as much of the paste as fits', () => {
  renderField({ title: 'a'.repeat(240) + 'b'.repeat(250) });
  input().focus();
  fireEvent.change(input(), {
    target: { value: 'a'.repeat(240) + 'P'.repeat(20) + 'b'.repeat(250) },
  });
  expect(value()).toBe('a'.repeat(240) + 'P'.repeat(10) + 'b'.repeat(250));
  expect((input() as HTMLInputElement).selectionStart).toBe(250);
});

test('text confirmed in the middle keeps the end', () => {
  renderField({ title: 'a'.repeat(250) + 'b'.repeat(248) });
  input().focus();
  fireEvent.compositionStart(input());
  fireEvent.change(input(), { target: { value: 'a'.repeat(250) + 'にほん' + 'b'.repeat(248) } });
  fireEvent.compositionEnd(input());
  expect(value()).toBe('a'.repeat(250) + 'にほ' + 'b'.repeat(248));
});

test('leaving mid-composition shows what is written, and typing after cuts again', () => {
  renderField();
  input().focus();
  fireEvent.compositionStart(input());
  fireEvent.change(input(), { target: { value: 'x'.repeat(510) } });
  // No compositionend: the input method was interrupted.
  fireEvent.blur(input());
  expect(value()).toBe('x'.repeat(500));
  input().focus();
  fireEvent.change(input(), { target: { value: 'x'.repeat(500) + 'y' } });
  expect(value()).toBe('x'.repeat(500));
});
