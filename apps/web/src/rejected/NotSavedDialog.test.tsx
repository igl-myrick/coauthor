import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { testDatabase } from '../test/render-app';
import { putDocument, putRejectedChange, putRejectedRename } from '../test/seed';
import { NotSavedDialog } from './NotSavedDialog';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

const announce = vi.fn();
const onClose = vi.fn();
const onDiscard = vi.fn();

function Harness({ documentId }: { documentId: Uuid }) {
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
          documentId={documentId}
          announce={announce}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          onDiscard={onDiscard}
          fallbackFocus={() => heading.current}
        />
      )}
    </>
  );
}

async function open(documentId: Uuid): Promise<HTMLElement> {
  announce.mockClear();
  onClose.mockClear();
  onDiscard.mockClear();
  render(<Harness documentId={documentId} />);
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
      [
        'Couldn\'t rename this document to "Q4 plan, final".',
        'You no longer have permission to edit it.',
      ],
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
