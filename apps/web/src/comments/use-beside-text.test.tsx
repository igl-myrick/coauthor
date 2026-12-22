import { act, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { device, THREE_LINES, type Device } from '@coauthor/editor/testing';
import { useBesideText } from './use-beside-text';

const devices: Device[] = [];

afterEach(() => {
  for (const opened of devices.splice(0)) opened.destroy();
});

function Beside({ on, place }: { on: Device; place: (element: HTMLElement) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useBesideText(on.editor, ref, place);
  return <div ref={ref}>Beside</div>;
}

const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      }),
  );

function setup() {
  const on = device({ content: THREE_LINES });
  devices.push(on);
  const place = vi.fn<(element: HTMLElement) => void>();
  const view = render(<Beside on={on} place={place} />);
  return { on, place, view };
}

test('places the element as soon as it is drawn', () => {
  const { place, view } = setup();
  expect(place).toHaveBeenCalledWith(view.getByText('Beside'));
});

test('places it once a frame, however many edits arrive', async () => {
  const { on, place } = setup();
  await nextFrame();
  place.mockClear();
  on.editor.commands.insertContentAt(1, 'a');
  on.editor.commands.insertContentAt(1, 'b');
  expect(place).not.toHaveBeenCalled();
  await nextFrame();
  expect(place).toHaveBeenCalledTimes(1);
});

test('uses the latest way to place it', async () => {
  const { on, place, view } = setup();
  const next = vi.fn<(element: HTMLElement) => void>();
  view.rerender(<Beside on={on} place={next} />);
  await nextFrame();
  place.mockClear();
  next.mockClear();
  on.editor.commands.insertContentAt(1, 'a');
  await nextFrame();
  expect(place).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(1);
});

test('stops once the element has gone', async () => {
  const { on, place, view } = setup();
  on.editor.commands.insertContentAt(1, 'a');
  view.unmount();
  place.mockClear();
  on.editor.commands.insertContentAt(1, 'b');
  await nextFrame();
  expect(place).not.toHaveBeenCalled();
});
