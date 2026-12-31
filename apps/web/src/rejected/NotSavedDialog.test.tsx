import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  createDocument,
  saveSetAside,
  type LocalDatabase,
  type RefusedEdits,
} from '@coauthor/sync';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { shortDateTime } from '../sharing/short-date';
import { fakeSupabase } from '../test/fake-supabase';
import { testDatabase } from '../test/render-app';
import {
  copyHolding,
  putDocument,
  putGrant,
  putRefusedEdits,
  putRejectedChange,
  putRejectedRename,
} from '../test/seed';
import * as Y from 'yjs';
import { NotSavedDialog } from './NotSavedDialog';
import { saveAsNewDocument } from './save-set-aside';

vi.mock('./save-set-aside', { spy: true });
vi.mock('../sharing/short-date', { spy: true });

let db: LocalDatabase;
let userId: Uuid;
let supabase: ReturnType<typeof fakeSupabase>;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  supabase = fakeSupabase();
  await bindUser(db, userId);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

const announce = vi.fn();
const onClose = vi.fn();
const onDiscard = vi.fn();
const onSaved = vi.fn();

function Harness({ documentId, hasSession }: { documentId: Uuid; hasSession: boolean }) {
  const [open, setOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        List
      </h1>
      <button
        onClick={() => {
          setOpen(true);
        }}
      >
        Opener
      </button>
      {open && (
        <NotSavedDialog
          db={db}
          supabase={supabase.client}
          hasSession={hasSession}
          documentId={documentId}
          announce={announce}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          onDiscard={onDiscard}
          onSaved={onSaved}
          fallbackFocus={() => heading.current}
        />
      )}
    </>
  );
}

async function open(documentId: Uuid, { hasSession = true } = {}): Promise<HTMLElement> {
  announce.mockClear();
  onClose.mockClear();
  onDiscard.mockClear();
  onSaved.mockClear();
  render(<Harness documentId={documentId} hasSession={hasSession} />);
  const opener = screen.getByRole('button', { name: 'Opener' });
  opener.focus();
  fireEvent.click(opener);
  return screen.findByRole('dialog');
}

const button = (name: string) => screen.getByRole('button', { name });
const opener = () => button('Opener');
const heading = () => screen.getByRole('heading', { name: 'List' });
const closed = () =>
  waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

describe('rejected changes', () => {
  let documentId: Uuid;

  beforeEach(async () => {
    documentId = (await putDocument(db, { title: 'Q4 plan' })).id;
    await putRejectedRename(db, documentId, 'Q4 plan, final', '2026-12-16T09:00:00.000Z');
  });

  test('lists each change with its reason', async () => {
    await putGrant(db, documentId, userId, 'viewer');
    await putRejectedChange(db, documentId, {
      op: 'grant.set',
      payload: { id: uuidv7(), resourceId: documentId, principalId: uuidv7(), role: 'viewer' },
      reason: 'forbidden',
      changedAt: '2026-12-16T09:01:00.000Z',
    });
    const dialog = await open(documentId);

    expect(screen.getByRole('dialog', { name: 'Changes not saved to "Q4 plan"' })).toBe(dialog);
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => [...item.children].map((line) => line.textContent)),
    ).toEqual([
      ['Couldn\'t rename this document to "Q4 plan, final".', 'Your role was changed to viewer.'],
      ["Couldn't give someone you added the viewer role.", 'Only the owner can do that.'],
    ]);
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((each) => each.getAttribute('aria-label') ?? each.textContent),
    ).toEqual(['Close', 'Dismiss']);
    expect(document.activeElement).toBe(button('Dismiss'));
  });

  test('Dismiss clears them', async () => {
    await open(documentId);
    fireEvent.click(button('Dismiss'));

    await closed();
    expect(await db.rejectedChanges.count()).toBe(0);
    expect(announce).toHaveBeenCalledExactlyOnceWith('Dismissed');
    // What opened it goes with the last change, so focus isn't left on it.
    expect(document.activeElement).toBe(heading());
  });

  test("a change that arrives meanwhile isn't dismissed", async () => {
    await open(documentId);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const remove = db.rejectedChanges.bulkDelete.bind(db.rejectedChanges);
    vi.spyOn(db.rejectedChanges, 'bulkDelete').mockImplementation(((keys: Uuid[]) =>
      held.then(() => remove(keys))) as never);
    fireEvent.click(button('Dismiss'));
    const late = await putRejectedRename(db, documentId, 'Late', '2026-12-16T10:00:00.000Z');
    await screen.findByText(/"Late"/);
    act(() => {
      release();
    });

    await waitFor(() => {
      expect(screen.getAllByRole('listitem')).toHaveLength(1);
    });
    expect(await db.rejectedChanges.toCollection().primaryKeys()).toEqual([late]);
    expect(onClose).not.toHaveBeenCalled();
  });

  test.each([
    [
      'Close',
      () => {
        expect(button('Close').title).toBe('Close');
        fireEvent.click(button('Close'));
      },
    ],
    [
      'Escape',
      (dialog: HTMLElement) => {
        fireEvent(dialog, new Event('cancel', { cancelable: true }));
      },
    ],
    [
      'the backdrop',
      (dialog: HTMLElement) => {
        fireEvent.pointerDown(dialog);
        fireEvent.click(dialog);
      },
    ],
  ])("closing by %s doesn't dismiss", async (_, close) => {
    const dialog = await open(documentId);
    close(dialog);

    await closed();
    expect(await db.rejectedChanges.count()).toBe(1);
    expect(announce).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener());
  });

  test('a press inside released on the backdrop leaves it open', async () => {
    const dialog = await open(documentId);
    fireEvent.pointerDown(within(dialog).getByRole('listitem'));
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
  });

  test.each([
    ['another tab dismisses them', () => db.rejectedChanges.clear()],
    ['the document goes', () => db.documents.delete(documentId)],
  ])('it closes when %s', async (_, change) => {
    await open(documentId);
    await act(async () => {
      await change();
    });

    await closed();
    expect(document.activeElement).toBe(heading());
  });

  test('a failed dismiss says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await open(documentId);
    vi.spyOn(db.rejectedChanges, 'bulkDelete').mockRejectedValueOnce(new Error('full'));
    fireEvent.click(button('Dismiss'));

    expect((await screen.findByRole('alert')).textContent).toBe(
      "Couldn't dismiss this. Try again.",
    );
    expect(warn).toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  test('is a bottom sheet on phones', async () => {
    installMatchMedia(false, 375);
    expect((await open(documentId)).getAttribute('data-layout')).toBe('phone');
  });
});

describe('a rejected create', () => {
  let documentId: Uuid;

  beforeEach(async () => {
    documentId = await createDocument(db, { title: 'Q4 plan' });
    await db.outbox.clear();
    await db.documents.update(documentId, { syncState: 'conflict', conflictReason: 'invalid' });
  });

  const rejectShare = () =>
    putRejectedChange(db, documentId, {
      op: 'grant.set',
      payload: { id: uuidv7(), resourceId: documentId, principalId: uuidv7(), role: 'viewer' },
      reason: 'not_found',
    });
  const confirmation = () => screen.findByRole('alertdialog', { name: 'Discard "Q4 plan"?' });

  test('explains itself', async () => {
    const dialog = await open(documentId);

    expect(screen.getByRole('dialog', { name: '"Q4 plan" isn\'t saved to the server' })).toBe(
      dialog,
    );
    expect(dialog.textContent).toContain(
      "The server didn't accept this new document, so it's only on this device and nobody else can open it.",
    );
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((each) => each.getAttribute('aria-label') ?? each.textContent),
    ).toEqual(['Close', 'Discard', 'Retry']);
    expect(document.activeElement).toBe(button('Retry'));
  });

  test('its rejected shares are listed', async () => {
    await rejectShare();
    const dialog = await open(documentId);
    expect((await within(dialog).findByRole('listitem')).textContent).toContain(
      "The server doesn't have this document.",
    );
  });

  test('Retry sends it again', async () => {
    await open(documentId);
    fireEvent.click(button('Retry'));

    await closed();
    expect((await db.outbox.toArray()).map((entry) => entry.op)).toEqual(['document.create']);
    expect(announce).toHaveBeenCalledExactlyOnceWith('Trying again');
    expect(document.activeElement).toBe(heading());
  });

  test('Retry closes it though a rejected share is left', async () => {
    await rejectShare();
    await open(documentId);
    fireEvent.click(button('Retry'));

    await closed();
    expect(await db.rejectedChanges.count()).toBe(1);
    // The badge that opened it stays for the share.
    expect(document.activeElement).toBe(opener());
  });

  test('a failed retry says so', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await open(documentId);
    vi.spyOn(db.outbox, 'add').mockRejectedValueOnce(new Error('full'));
    fireEvent.click(button('Retry'));

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't retry this. Try again.");
    expect(await db.documents.get(documentId)).toMatchObject({ syncState: 'conflict' });
    expect(onClose).not.toHaveBeenCalled();
  });

  test('Discard asks first', async () => {
    await open(documentId);
    // A browser focuses a button when it's clicked; jsdom doesn't.
    button('Discard').focus();
    fireEvent.click(button('Discard'));
    const asked = await confirmation();
    expect(asked.textContent).toContain(
      "It's only on this device, so this deletes it and everything in it. This can't be undone.",
    );
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(button('Discard'));
    expect(onDiscard).not.toHaveBeenCalled();

    fireEvent.click(button('Discard'));
    fireEvent.click(within(await confirmation()).getByRole('button', { name: 'Discard' }));
    await closed();
    expect(onDiscard).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(document.body);
  });

  test('the confirmation goes when the create succeeds', async () => {
    await open(documentId);
    fireEvent.click(button('Discard'));
    await confirmation();
    await act(async () => {
      await db.documents.put({
        ...(await putDocument(db, { id: documentId, title: 'Q4 plan', version: 1 })),
      });
    });

    await closed();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onDiscard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(heading());
  });

  test('Escape in the confirmation closes only it', async () => {
    await open(documentId);
    fireEvent.click(button('Discard'));
    fireEvent(await confirmation(), new Event('cancel', { cancelable: true, bubbles: true }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('refused edits', () => {
  const REFUSED = "Couldn't save your offline changes to this document.";
  const SAVE = 'Save as a new document';
  const FAILED = "Couldn't save this. Check your connection and try again.";
  const saving = vi.mocked(saveAsNewDocument);
  let documentId: Uuid;

  beforeEach(async () => {
    saving.mockClear();
    documentId = (await putDocument(db, { title: 'Q4 plan' })).id;
    supabase.rpc.mockResolvedValue({ data: true, error: null } as never);
  });

  const keep = (text = 'mine', overrides: Partial<RefusedEdits> = {}) =>
    putRefusedEdits(db, documentId, { copy: copyHolding(text), ...overrides });
  /** The words of each line, without its buttons. */
  const lines = () =>
    screen
      .getAllByRole('listitem')
      .map((item) => [...item.querySelectorAll('p')].map((line) => line.textContent));
  const buttons = (within_: HTMLElement) =>
    within(within_)
      .queryAllByRole('button')
      .map((each) => each.getAttribute('aria-label') ?? each.textContent);
  /** What `aria-describedby` makes a screen reader say. */
  const describedBy = (element: HTMLElement) =>
    (element.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
  const confirmation = () =>
    screen.findByRole('alertdialog', { name: 'Discard your changes to "Q4 plan"?' });
  /** Makes the server's answer wait until it is given. */
  function holdAnswer() {
    let answer: (result: { data: unknown; error: unknown }) => void = () => {};
    supabase.rpc.mockImplementation((() => new Promise((resolve) => (answer = resolve))) as never);
    return (data: unknown, error: unknown = null) => {
      act(() => {
        answer({ data, error });
      });
    };
  }
  const copies = () => db.documents.filter((row) => row.title.startsWith('Copy of')).toArray();

  test('a kept copy has its own buttons and no Dismiss', async () => {
    await keep();
    const dialog = await open(documentId);

    expect(screen.getByRole('dialog', { name: 'Changes not saved to "Q4 plan"' })).toBe(dialog);
    expect(lines()).toEqual([[REFUSED, 'Your role was changed to viewer.']]);
    expect(buttons(dialog)).toEqual(['Close', 'Discard', SAVE]);
    expect(buttons(screen.getByRole('listitem'))).toEqual(['Discard', SAVE]);
    expect(document.activeElement).toBe(button(SAVE));
  });

  test('with copying off there is only a notice', async () => {
    await putRefusedEdits(db, documentId, { role: 'commenter' });
    const dialog = await open(documentId);

    expect(lines()).toEqual([
      [
        REFUSED,
        "Your role was changed to commenter. The owner has turned off copying, so your changes can't be saved as a new document.",
      ],
    ]);
    expect(buttons(dialog)).toEqual(['Close', 'Dismiss']);
    fireEvent.click(button('Dismiss'));
    await closed();
    expect(await db.refusedEdits.count()).toBe(0);
    expect(announce).toHaveBeenCalledExactlyOnceWith('Dismissed');
    expect(document.activeElement).toBe(heading());
  });

  test.each([
    [1, "Couldn't save 1 comment."],
    [2, "Couldn't save 2 comments."],
    [0, "Couldn't save your changes to comments."],
  ])('comments: %i', async (comments, words) => {
    await putRefusedEdits(db, documentId, { kind: 'comments', comments });
    const dialog = await open(documentId);
    expect(lines()).toEqual([[words, 'Your role was changed to viewer.']]);
    expect(buttons(dialog)).toEqual(['Close', 'Dismiss']);
  });

  test('Dismiss clears the other lines and leaves the copy', async () => {
    const { id } = await keep();
    await putRefusedEdits(db, documentId, { kind: 'comments', comments: 2 });
    await putRejectedRename(db, documentId, 'Final');
    const dialog = await open(documentId);
    expect(lines()).toHaveLength(3);
    button('Dismiss').focus();
    fireEvent.click(button('Dismiss'));

    await waitFor(() => {
      expect(lines()).toEqual([[REFUSED, 'Your role was changed to viewer.']]);
    });
    expect(await db.rejectedChanges.count()).toBe(0);
    expect(await db.refusedEdits.toCollection().primaryKeys()).toEqual([id]);
    expect(buttons(dialog)).toEqual(['Close', 'Discard', SAVE]);
    expect(onClose).not.toHaveBeenCalled();
    // The button went, so the dialog has focus.
    await waitFor(() => {
      expect(document.activeElement).toBe(dialog);
    });
    // Said inside the dialog: what is outside an open one isn't read.
    expect((await within(dialog).findByText('Dismissed')).getAttribute('role')).toBe('status');
  });

  test("a notice that arrives meanwhile isn't dismissed", async () => {
    await putRefusedEdits(db, documentId, { kind: 'comments', comments: 1 });
    await open(documentId);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const remove = db.refusedEdits.bulkDelete.bind(db.refusedEdits);
    vi.spyOn(db.refusedEdits, 'bulkDelete').mockImplementation(((keys: Uuid[]) =>
      held.then(() => remove(keys))) as never);
    fireEvent.click(button('Dismiss'));
    await putRefusedEdits(db, documentId, { kind: 'comments', comments: 7 });
    await screen.findByText("Couldn't save 7 comments.");
    act(() => {
      release();
    });

    await waitFor(() => {
      expect(lines()).toHaveLength(1);
    });
    expect(lines()[0]![0]).toBe("Couldn't save 7 comments.");
    expect(onClose).not.toHaveBeenCalled();
  });

  test('two copies each have their own', async () => {
    await keep('older', { refusedAt: '2026-12-16T09:00:00.000Z' });
    const newer = await keep('newer', { refusedAt: '2026-12-17T09:00:00.000Z', role: 'commenter' });
    const dialog = await open(documentId);
    const at = (iso: string) => shortDateTime(iso, new Date());
    const [older, later] = [at('2026-12-16T09:00:00.000Z'), at('2026-12-17T09:00:00.000Z')];
    expect(lines().map(([, why]) => why)).toEqual([
      `Your role was changed to viewer. Set aside ${older}.`,
      `Your role was changed to commenter. Set aside ${later}.`,
    ]);
    // Read out with each button, so that it says which copy it is for.
    expect(
      screen.getAllByRole('listitem').map((item) =>
        within(item)
          .getAllByRole('button')
          .map((each) => describedBy(each)),
      ),
    ).toEqual(
      lines().map(([what, why]) => {
        const about = `${what} ${why}`;
        return [about, about];
      }),
    );
    const [first] = screen.getAllByRole('listitem');
    fireEvent.click(within(first!).getByRole('button', { name: 'Discard' }));
    fireEvent.click(within(await confirmation()).getByRole('button', { name: 'Discard' }));

    await waitFor(() => {
      // Alone, it needs no date.
      expect(lines()).toEqual([[REFUSED, 'Your role was changed to commenter.']]);
    });
    expect(await db.refusedEdits.toCollection().primaryKeys()).toEqual([newer.id]);
    expect(onClose).not.toHaveBeenCalled();
    expect(await within(dialog).findByText('Discarded')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(dialog);
    });
  });

  test('a document without a title', async () => {
    await db.documents.update(documentId, { title: '' });
    await keep();
    await open(documentId);
    expect(
      screen.getByRole('dialog', { name: 'Changes not saved to "Untitled document"' }),
    ).toBeTruthy();
    fireEvent.click(button('Discard'));
    expect(
      await screen.findByRole('alertdialog', {
        name: 'Discard your changes to "Untitled document"?',
      }),
    ).toBeTruthy();
  });

  test('saving asks the server first, then opens the new document', async () => {
    await keep();
    const answer = holdAnswer();
    await open(documentId);
    fireEvent.click(button(SAVE));
    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledExactlyOnceWith('authorize_copy', {
        p_source_id: documentId,
      });
    });
    expect(await copies()).toEqual([]);
    expect(button(SAVE).getAttribute('aria-disabled')).toBe('true');
    expect(button('Discard').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('Discard'));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    answer(true);
    await closed();
    const [copy] = await copies();
    expect(copy?.title).toBe('Copy of Q4 plan');
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledExactlyOnceWith(copy?.id);
    });
    expect(await db.refusedEdits.count()).toBe(0);
  });

  test('a screen reader hears that it is saving, each time', async () => {
    await keep();
    const answer = holdAnswer();
    const dialog = await open(documentId);
    const status = within(dialog).getByRole('status');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fireEvent.click(button(SAVE));
    await waitFor(() => {
      expect(status.textContent).toBe('Saving as a new document');
    });
    // Only here: the app's own announcements would come after the dialog.
    expect(announce).not.toHaveBeenCalled();

    answer(null, { message: 'down' });
    await screen.findByRole('alert');
    fireEvent.click(button(SAVE));
    // Emptied first, so that the same words are read again.
    expect(status.textContent).toBe('');
    await waitFor(() => {
      expect(status.textContent).toBe('Saving as a new document');
    });
  });

  test.each([
    ['Jan 14, 3:05 p.m.', 'Set aside Jan 14, 3:05 p.m.'],
    ['Jan 14, 3:05 PM', 'Set aside Jan 14, 3:05 PM.'],
  ])('the date line ends in one full stop: %s', async (when, words) => {
    vi.mocked(shortDateTime).mockReturnValue(when);
    await keep('older');
    await keep('newer');
    await open(documentId);
    expect(lines().map(([, why]) => why)).toEqual([
      `Your role was changed to viewer. ${words}`,
      `Your role was changed to viewer. ${words}`,
    ]);
  });

  test('pressed twice, it makes one document', async () => {
    await keep();
    await open(documentId);
    fireEvent.click(button(SAVE));
    fireEvent.click(button(SAVE));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledOnce();
    });
    expect(supabase.rpc).toHaveBeenCalledOnce();
    expect(await copies()).toHaveLength(1);
  });

  test('it opens the new document though the dialog saw the copy go first', async () => {
    await keep();
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    saving.mockImplementationOnce(async ({ edits }) => {
      const id = await saveSetAside(db, edits.id, {
        title: 'Copy of Q4 plan',
        content: new Y.Doc(),
      });
      await held;
      return id;
    });
    await open(documentId);
    fireEvent.click(button(SAVE));
    await closed();
    expect(onSaved).not.toHaveBeenCalled();
    act(() => {
      finish();
    });
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledOnce();
    });
  });

  test('closed meanwhile, it still saves but opens nothing', async () => {
    await keep();
    const answer = holdAnswer();
    await open(documentId);
    fireEvent.click(button(SAVE));
    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalled();
    });
    fireEvent.click(button('Close'));
    await closed();
    answer(true);

    // What it would open the document after.
    await act(async () => {
      expect(await saving.mock.results[0]!.value).toEqual(expect.any(String));
    });
    expect(await copies()).toHaveLength(1);
    expect(onSaved).not.toHaveBeenCalled();
  });

  test('saved in another tab meanwhile, it closes without opening anything', async () => {
    const { id } = await keep();
    const answer = holdAnswer();
    await open(documentId);
    fireEvent.click(button(SAVE));
    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalled();
    });
    await act(async () => {
      await db.refusedEdits.delete(id);
    });
    await closed();
    answer(true);
    await act(async () => {
      expect(await saving.mock.results[0]!.value).toBeNull();
    });
    expect(await copies()).toEqual([]);
    expect(onSaved).not.toHaveBeenCalled();
  });

  test.each([
    ['offline', false, true, 'You need to be online to save this'],
    ['signed out', true, false, 'Sign in again to save this'],
  ])('%s, saving is disabled and says why', async (_, online, hasSession, hint) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
    await keep();
    await open(documentId, { hasSession });
    const save = button(SAVE);
    expect(save.getAttribute('aria-disabled')).toBe('true');
    const about = `${REFUSED} Your role was changed to viewer.`;
    expect(describedBy(save)).toBe(`${about} ${hint}`);
    expect(describedBy(button('Discard'))).toBe(about);
    fireEvent.click(save);
    expect(supabase.rpc).not.toHaveBeenCalled();
    // Nothing to wait for: an announcement would show after 100 ms.
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toBe('');
    // Discarding needs no server.
    expect(button('Discard').getAttribute('aria-disabled')).not.toBe('true');
  });

  test.each([
    ['online', true],
    ['offline', false],
  ])('in Trash and %s, saving is disabled until it is restored', async (_, online) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
    await db.documents.update(documentId, { deletedAt: '2026-12-20T09:00:00.000Z' });
    await keep();
    await open(documentId);
    expect(button(SAVE).getAttribute('aria-disabled')).toBe('true');
    expect(describedBy(button(SAVE))).toBe(
      `${REFUSED} Your role was changed to viewer. You can't save this while the document is in Trash`,
    );
    fireEvent.click(button(SAVE));
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(button('Discard').getAttribute('aria-disabled')).not.toBe('true');

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await db.documents.update(documentId, { deletedAt: null });
    });
    await waitFor(() => {
      expect(button(SAVE).getAttribute('aria-disabled')).not.toBe('true');
    });
    fireEvent.click(button(SAVE));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledOnce();
    });
  });

  test('changes set aside from a document in Trash can be discarded', async () => {
    await db.documents.update(documentId, { deletedAt: '2026-12-20T09:00:00.000Z' });
    await keep();
    await open(documentId);
    fireEvent.click(button('Discard'));
    fireEvent.click(within(await confirmation()).getByRole('button', { name: 'Discard' }));
    await closed();
    expect(await db.refusedEdits.count()).toBe(0);
  });

  test('online and signed in, there is no hint', async () => {
    await keep();
    await open(documentId);
    expect(button(SAVE).getAttribute('aria-disabled')).not.toBe('true');
    expect(describedBy(button(SAVE))).toBe(`${REFUSED} Your role was changed to viewer.`);
  });

  test.each([
    ['refused', { data: false, error: null }, 'The owner has turned off copying'],
    ['failed', { data: null, error: new Error('Failed to fetch') }, FAILED],
  ])('%s, it says so and keeps the copy', async (_, answer, words) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await keep();
    supabase.rpc.mockResolvedValueOnce(answer as never);
    await open(documentId);
    fireEvent.click(button(SAVE));

    expect((await screen.findByRole('alert')).textContent).toBe(words);
    expect(await db.refusedEdits.count()).toBe(1);
    expect(await copies()).toEqual([]);
    expect(onSaved).not.toHaveBeenCalled();

    // It can be tried again.
    fireEvent.click(button(SAVE));
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledOnce();
    });
  });

  test('Discard asks first', async () => {
    await keep();
    await open(documentId);
    button('Discard').focus();
    fireEvent.click(button('Discard'));
    const asked = await confirmation();
    expect(asked.textContent).toContain("This can't be undone.");
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(button('Discard'));
    expect(await db.refusedEdits.count()).toBe(1);

    fireEvent.click(button('Discard'));
    fireEvent.click(within(await confirmation()).getByRole('button', { name: 'Discard' }));
    await closed();
    expect(await db.refusedEdits.count()).toBe(0);
    expect(announce).toHaveBeenCalledExactlyOnceWith('Discarded');
    expect(onDiscard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(heading());
  });

  test('a failed discard says so', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await keep();
    await open(documentId);
    vi.spyOn(db.refusedEdits, 'bulkDelete').mockRejectedValueOnce(new Error('full'));
    fireEvent.click(button('Discard'));
    fireEvent.click(within(await confirmation()).getByRole('button', { name: 'Discard' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Couldn't discard this. Try again.",
    );
    expect(announce).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  test('the confirmation goes when another tab discards the copy', async () => {
    const { id } = await keep();
    await open(documentId);
    button('Discard').focus();
    fireEvent.click(button('Discard'));
    await confirmation();
    await act(async () => {
      await db.refusedEdits.delete(id);
    });
    await closed();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(announce).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(heading());
  });
});
