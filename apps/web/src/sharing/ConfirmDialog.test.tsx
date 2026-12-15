import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

function setup(overrides: { tone?: 'primary' | 'danger' } = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <ConfirmDialog
      title="Leave the room?"
      body={<p>You can come back later.</p>}
      confirmLabel="Leave"
      tone={overrides.tone ?? 'primary'}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />,
  );
  return {
    onConfirm,
    onCancel,
    dialog: screen.getByRole('alertdialog', { name: 'Leave the room?' }),
  };
}

test('opens with focus on Cancel', () => {
  const { dialog } = setup();
  expect(dialog.hasAttribute('open')).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
});

test('names itself by its title and body', () => {
  const { dialog } = setup();
  const describedBy = dialog.getAttribute('aria-describedby');
  if (describedBy === null) throw new Error('no description');
  expect(document.getElementById(describedBy)?.textContent).toBe('You can come back later.');
});

test('Cancel and Escape call onCancel; the confirm button calls onConfirm', () => {
  const { dialog, onCancel, onConfirm } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(onCancel).toHaveBeenCalledTimes(2);
  expect(onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

test('a backdrop click does nothing', () => {
  const { dialog, onCancel, onConfirm } = setup();
  fireEvent.click(dialog);
  expect(onCancel).not.toHaveBeenCalled();
  expect(onConfirm).not.toHaveBeenCalled();
});

test('Escape closes only the confirmation', () => {
  const parentCancel = vi.fn();
  const parentBackdrop = vi.fn();
  const onCancel = vi.fn();
  render(
    <dialog
      open
      onCancel={parentCancel}
      onClick={(event) => {
        if (event.target === event.currentTarget) parentBackdrop();
      }}
    >
      <ConfirmDialog
        title="Sure?"
        body="Really."
        confirmLabel="Yes"
        tone="primary"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />
    </dialog>,
  );
  const confirmation = screen.getByRole('alertdialog', { name: 'Sure?' });
  fireEvent(confirmation, new Event('cancel', { cancelable: true, bubbles: true }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(parentCancel).not.toHaveBeenCalled();
  fireEvent.click(confirmation);
  expect(parentBackdrop).not.toHaveBeenCalled();
});

function Opener({ removeOpener }: { removeOpener: boolean }) {
  const [open, setOpen] = useState(false);
  const [openerShown, setOpenerShown] = useState(true);
  return (
    <>
      {openerShown && (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
          }}
        >
          Ask
        </button>
      )}
      <button type="button" id="fallback">
        Fallback
      </button>
      {open && (
        <ConfirmDialog
          title="Sure?"
          body="Really."
          confirmLabel="Yes"
          tone="primary"
          onConfirm={() => {
            if (removeOpener) setOpenerShown(false);
            setOpen(false);
          }}
          onCancel={() => {
            setOpen(false);
          }}
          fallbackFocus={() => document.getElementById('fallback')}
        />
      )}
    </>
  );
}

test('focus returns to the opener, or to the fallback when the opener is gone', () => {
  const { unmount } = render(<Opener removeOpener={false} />);
  const ask = screen.getByRole('button', { name: 'Ask' });
  ask.focus();
  fireEvent.click(ask);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(ask);
  unmount();

  render(<Opener removeOpener />);
  const again = screen.getByRole('button', { name: 'Ask' });
  again.focus();
  fireEvent.click(again);
  fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fallback' }));
});

test('the danger tone marks the confirm button', () => {
  setup({ tone: 'danger' });
  expect(screen.getByRole('button', { name: 'Leave' }).dataset.tone).toBe('danger');
});

test('closes itself before returning focus, so the opener is no longer inert', () => {
  // jsdom has no inertness; in a browser, focusing the opener while the modal is still open
  // does nothing, and removing the dialog then drops focus to the page.
  const order: string[] = [];
  const close = vi.spyOn(HTMLDialogElement.prototype, 'close');
  close.mockImplementation(function (this: HTMLDialogElement) {
    order.push('close');
    this.removeAttribute('open');
  });
  render(<Opener removeOpener={false} />);
  const ask = screen.getByRole('button', { name: 'Ask' });
  ask.addEventListener('focus', () => order.push('focus opener'));
  ask.focus();
  order.length = 0;
  fireEvent.click(ask);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(order).toEqual(['close', 'focus opener']);
  close.mockRestore();
});
