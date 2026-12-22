import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ModalDialog } from './ModalDialog';

afterEach(() => {
  vi.restoreAllMocks();
});

type Props = Partial<ComponentProps<typeof ModalDialog>>;

/** A button that opens a dialog, which closes when it asks to. */
function Page({ openerStays = true, ...props }: Props & { openerStays?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {(openerStays || !open) && (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
          }}
        >
          Open
        </button>
      )}
      <button type="button">Elsewhere</button>
      {open && (
        <ModalDialog
          label="Room"
          onClose={() => {
            setOpen(false);
          }}
          {...props}
        >
          {props.children ?? <button type="button">Inside</button>}
        </ModalDialog>
      )}
    </>
  );
}

const button = (name: string) => screen.getByRole('button', { name });
const cancel = (dialog: HTMLElement) =>
  fireEvent(dialog, new Event('cancel', { cancelable: true, bubbles: true }));

function open(props: Props & { openerStays?: boolean } = {}) {
  const view = render(<Page {...props} />);
  const opener = button('Open');
  opener.focus();
  fireEvent.click(opener);
  return { view, opener, dialog: screen.getByRole<HTMLDialogElement>('dialog', { name: 'Room' }) };
}

test('opens as a modal, with focus where it is told', () => {
  const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
  open({ initialFocus: (dialog) => dialog.querySelector('button') });
  expect(showModal).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(button('Inside'));
});

test('takes focus itself when there is nothing to start on', () => {
  const { dialog } = open({ initialFocus: () => null });
  expect(document.activeElement).toBe(dialog);
});

test('Escape asks to close, and leaves closing to its owner', () => {
  const onClose = vi.fn();
  const { dialog } = open({ onClose });
  const event = new Event('cancel', { cancelable: true, bubbles: true });
  fireEvent(dialog, event);
  expect(event.defaultPrevented).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(dialog.open).toBe(true);
});

test('the browser closing it is reported too', () => {
  const { dialog } = open();
  act(() => {
    dialog.close();
  });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('focus goes back to the opener, once the dialog has closed', () => {
  const { opener, dialog } = open({ initialFocus: (it) => it.querySelector('button') });
  let wasOpen: boolean | null = null;
  opener.addEventListener('focus', () => {
    wasOpen = dialog.open;
  });
  cancel(dialog);
  expect(document.activeElement).toBe(opener);
  expect(wasOpen).toBe(false);
});

test('closing it does not ask to close again', () => {
  const onClose = vi.fn();
  const view = render(
    <ModalDialog label="Room" onClose={onClose}>
      Text
    </ModalDialog>,
  );
  view.unmount();
  expect(onClose).not.toHaveBeenCalled();
});

test('focus goes to the fallback when the opener has gone, or is about to', () => {
  const fallbackFocus = () => button('Elsewhere');
  const gone = open({ openerStays: false, fallbackFocus });
  gone.view.rerender(<Page openerStays={false} fallbackFocus={fallbackFocus} />);
  // The opener that comes back is a new button.
  cancel(screen.getByRole('dialog', { name: 'Room' }));
  expect(document.activeElement).toBe(button('Elsewhere'));
  gone.view.unmount();

  const going = open({ fallbackFocus, openerGoes: () => true });
  cancel(going.dialog);
  expect(document.activeElement).toBe(button('Elsewhere'));
});

test('focus goes where it is sent instead of the opener', () => {
  const { dialog } = open({ returnFocus: () => button('Elsewhere') });
  cancel(dialog);
  expect(document.activeElement).toBe(button('Elsewhere'));
});

test('focus already moved elsewhere stays there', () => {
  const { dialog } = open({ initialFocus: (it) => it.querySelector('button') });
  act(() => {
    dialog.close();
    button('Elsewhere').focus();
  });
  expect(document.activeElement).toBe(button('Elsewhere'));
});

test('a press and release on the backdrop closes it; a drag out of it does not', () => {
  const { dialog } = open();
  fireEvent.pointerDown(button('Inside'));
  fireEvent.click(dialog);
  expect(screen.queryByRole('dialog')).not.toBeNull();
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('one that needs a decision ignores its backdrop', () => {
  const { dialog } = open({ backdropCloses: false });
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  expect(screen.queryByRole('dialog')).not.toBeNull();
});

test('a dialog inside closes alone', () => {
  const outer = vi.fn();
  const inner = vi.fn();
  render(
    <ModalDialog label="Outer" onClose={outer}>
      <ModalDialog label="Inner" onClose={inner}>
        Text
      </ModalDialog>
    </ModalDialog>,
  );
  const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Inner' });
  cancel(dialog);
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  act(() => {
    dialog.close();
  });
  expect(inner).toHaveBeenCalledTimes(3);
  expect(outer).not.toHaveBeenCalled();
});

test('one that goes with a dialog inside it closes both before focus returns', () => {
  const { opener } = open({
    children: (
      <ModalDialog label="Inner" onClose={() => undefined}>
        Text
      </ModalDialog>
    ),
  });
  const dialogs = [...document.querySelectorAll('dialog')];
  expect(dialogs).toHaveLength(2);
  let openThen = -1;
  opener.addEventListener('focus', () => {
    openThen = dialogs.filter((dialog) => dialog.open).length;
  });
  cancel(screen.getByRole('dialog', { name: 'Room' }));
  expect(openThen).toBe(0);
  expect(document.activeElement).toBe(opener);
});

test('keeps focus when a control that had it goes', () => {
  const ui = (mode: string) => (
    <ModalDialog
      label="Room"
      onClose={() => undefined}
      contentKey={mode}
      initialFocus={(dialog) => dialog.querySelector('button')}
    >
      <button key={mode} type="button">
        {mode}
      </button>
    </ModalDialog>
  );
  const view = render(ui('first'));
  view.rerender(ui('second'));
  expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Room' }));
});
