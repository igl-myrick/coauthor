import { contentExtensions } from '@coauthor/editor';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Editor, type JSONContent } from '@tiptap/react';
import { createRef } from 'react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { LinkPopover } from './LinkPopover';
import { readToolbarState } from './toolbar-state';

// jsdom doesn't lay out text: ProseMirror scrolls the selection into view on focus.
beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

let editor: Editor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

const text = (value: string, marks?: JSONContent['marks']): JSONContent =>
  marks === undefined ? { type: 'text', text: value } : { type: 'text', text: value, marks };

function setup(content: JSONContent[], selection: number | { from: number; to: number }) {
  const element = document.createElement('div');
  document.body.append(element);
  editor = new Editor({
    element,
    extensions: contentExtensions,
    content: { type: 'doc', content: [{ type: 'paragraph', content }] },
  });
  editor.commands.setTextSelection(selection);
  const anchorRef = createRef<HTMLButtonElement>();
  const onDone = vi.fn();
  const ed = editor;
  render(
    <>
      <button ref={anchorRef} type="button">
        Link
      </button>
      <LinkPopover
        editor={ed}
        anchorRef={anchorRef}
        current={readToolbarState(ed).link}
        onDone={onDone}
      />
    </>,
  );
  const field = () => screen.getByRole('textbox', { name: 'Link address' });
  const apply = (value: string) => {
    fireEvent.change(field(), { target: { value } });
    fireEvent.submit(field());
  };
  return { ed, onDone, field, apply };
}

/** Each text node's text and link href, in order. */
const links = (ed: Editor): [string | undefined, unknown][] => {
  const nodes: JSONContent[] = ed.getJSON().content?.[0]?.content ?? [];
  return nodes.map((node) => {
    const link = node.marks?.find((mark) => mark.type === 'link');
    const href: unknown = link?.attrs?.['href'];
    return [node.text, href ?? null];
  });
};

const LINK = { type: 'link', attrs: { href: 'https://old.example' } };

test('applies to the selection', () => {
  const { ed, onDone, apply } = setup([text('click here')], { from: 7, to: 11 });
  apply('example.com');
  expect(links(ed)).toEqual([
    ['click ', null],
    ['here', 'https://example.com'],
  ]);
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('edits the whole link from an empty cursor', () => {
  const { ed, field, apply } = setup([text('go '), text('there', [LINK])], 6);
  expect((field() as HTMLInputElement).value).toBe('https://old.example');
  apply('new.example');
  expect(links(ed)).toEqual([
    ['go ', null],
    ['there', 'https://new.example'],
  ]);
});

test('inserts linked text with nothing selected', () => {
  const { ed, apply } = setup([text('mail ')], 6);
  apply('ana@example.com');
  expect(links(ed)).toEqual([
    ['mail ', null],
    ['ana@example.com', 'mailto:ana@example.com'],
  ]);
});

test('refuses a disallowed address', () => {
  const { ed, onDone, field, apply } = setup([text('click here')], { from: 7, to: 11 });
  const before = JSON.stringify(ed.getJSON());
  apply('javascript:alert(1)');
  const error = screen.getByText('Enter a web or email address');
  expect(field().getAttribute('aria-describedby')).toBe(error.id);
  expect(field().getAttribute('aria-invalid')).toBe('true');
  expect(JSON.stringify(ed.getJSON())).toBe(before);
  expect(onDone).not.toHaveBeenCalled();
});

test('Remove link shows only inside a link and removes all of it', () => {
  const outside = setup([text('plain')], 2);
  expect(screen.queryByRole('button', { name: 'Remove link' })).toBeNull();
  outside.ed.destroy();
  document.body.innerHTML = '';

  const { ed, onDone } = setup([text('go '), text('there', [LINK])], 6);
  fireEvent.click(screen.getByRole('button', { name: 'Remove link' }));
  expect(links(ed)).toEqual([['go there', null]]);
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('Escape closes and returns focus to the editor', async () => {
  const { ed, onDone, field } = setup([text('plain')], 2);
  fireEvent.keyDown(field(), { key: 'Escape' });
  expect(onDone).toHaveBeenCalledTimes(1);
  // Tiptap focuses on the next animation frame.
  await waitFor(() => {
    expect(document.activeElement).toBe(ed.view.dom);
  });
});

test('Tab out of the link field closes it', () => {
  const { onDone, field } = setup([{ type: 'text', text: 'Hello' }], { from: 1, to: 6 });
  fireEvent.focusOut(field(), { relatedTarget: screen.getByRole('button', { name: 'Link' }) });
  expect(onDone).toHaveBeenCalled();
});
