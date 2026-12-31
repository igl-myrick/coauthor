import { expect, test, vi } from 'vitest';
import { askBeforeLeaving } from './ask-before-leaving';

/** A content manager whose unsaved documents the test sets. */
function fakeContent() {
  let unsaved: string[] = [];
  const listeners = new Set<() => void>();
  return {
    content: {
      unsavedDocuments: () => unsaved,
      onUnsavedChange: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    setUnsaved: (ids: string[]) => {
      unsaved = ids;
      for (const listener of [...listeners]) listener();
    },
    listeners,
  };
}

/** Whether the browser would ask, if the tab closed now. */
const asks = (page: EventTarget) =>
  !page.dispatchEvent(new Event('beforeunload', { cancelable: true }));

test('asks only while a document has unsaved edits', () => {
  const page = new EventTarget();
  const { content, setUnsaved } = fakeContent();
  askBeforeLeaving(content, page);
  expect(asks(page)).toBe(false);
  setUnsaved(['one']);
  expect(asks(page)).toBe(true);
  setUnsaved(['one', 'two']);
  setUnsaved(['two']);
  expect(asks(page)).toBe(true);
  setUnsaved([]);
  expect(asks(page)).toBe(false);
});

// Those ignore `preventDefault` here, and only look at `returnValue`.
test('asks in older browsers too', () => {
  const page = new EventTarget();
  const { content, setUnsaved } = fakeContent();
  askBeforeLeaving(content, page);
  setUnsaved(['one']);
  const event = Object.defineProperty(
    new Event('beforeunload', { cancelable: true }),
    'returnValue',
    {
      value: '',
      writable: true,
    },
  );
  page.dispatchEvent(event);
  expect(event.returnValue).toBe(true);
});

test('listens to the page only while there is something to ask about', () => {
  const page = new EventTarget();
  const add = vi.spyOn(page, 'addEventListener');
  const remove = vi.spyOn(page, 'removeEventListener');
  const { content, setUnsaved } = fakeContent();
  askBeforeLeaving(content, page);
  setUnsaved([]);
  expect(add).not.toHaveBeenCalled();
  setUnsaved(['one']);
  expect(add).toHaveBeenCalledOnce();
  setUnsaved([]);
  expect(remove).toHaveBeenCalledOnce();
});

test('asks about edits that were unsaved before, and stops when told', () => {
  const page = new EventTarget();
  const { content, setUnsaved, listeners } = fakeContent();
  setUnsaved(['one']);
  const stop = askBeforeLeaving(content, page);
  expect(asks(page)).toBe(true);
  stop();
  expect(asks(page)).toBe(false);
  expect(listeners.size).toBe(0);
});
