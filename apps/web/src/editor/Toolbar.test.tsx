import { CONTENT_FIELD } from '@coauthor/editor';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { installMatchMedia } from '../test/match-media';
import { ContentEditor } from './ContentEditor';
import { Toolbar } from './Toolbar';

// jsdom doesn't lay out text: ProseMirror scrolls the selection into view on focus.
beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(() => {
  installMatchMedia(false, 1280);
});

function docWithParagraph(text: string): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(CONTENT_FIELD).insert(0, [paragraph]);
  return doc;
}

let current: Editor | null = null;

type CommentProps = Pick<Parameters<typeof Toolbar>[0], 'comment' | 'commentOnly'>;

function Harness({ doc, comment = {} }: { doc: Y.Doc; comment?: CommentProps }) {
  const [editor, setEditor] = useState<Editor | null>(null);
  return (
    <>
      {editor !== null && <Toolbar editor={editor} {...comment} />}
      <ContentEditor
        doc={doc}
        editable={comment.commentOnly !== true}
        label="Notes"
        onContentError={() => undefined}
        onReady={(ready) => {
          current = ready;
          setEditor(ready);
        }}
      />
    </>
  );
}

async function setup(text = 'Hello world', comment?: CommentProps) {
  render(<Harness doc={docWithParagraph(text)} {...(comment === undefined ? {} : { comment })} />);
  // By attribute: a hidden toolbar (phones, before editing) has no accessible name to match.
  const toolbar = await waitFor(() => {
    const found = document.querySelector('[role="toolbar"][aria-label="Formatting"]');
    if (!(found instanceof HTMLElement)) throw new Error('no toolbar');
    return found;
  });
  const editor = current;
  if (editor === null) throw new Error('no editor');
  await waitFor(() => {
    expect(editor.isEditable).toBe(comment?.commentOnly !== true);
  });
  return { toolbar, editor };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const select = (editor: Editor, from: number, to: number) => {
  act(() => {
    editor.commands.setTextSelection({ from, to });
  });
};

test('is a toolbar named Formatting, with its controls in order', async () => {
  const { toolbar } = await setup();
  const names = within(toolbar)
    .getAllByRole('button')
    .map((control) => control.getAttribute('aria-label'));
  expect(names).toEqual([
    'Paragraph style: Normal text',
    'Bold',
    'Italic',
    'Underline',
    'Text color',
    'Highlight',
    'Bulleted list',
    'Numbered list',
    'Link',
    'More',
  ]);
});

test.each([
  ['Bold', 'bold'],
  ['Italic', 'italic'],
  ['Underline', 'underline'],
])('%s applies its mark and shows it', async (name, mark) => {
  const { editor } = await setup();
  select(editor, 7, 12);
  expect(button(name).getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(button(name));
  await waitFor(() => {
    expect(editor.isActive(mark)).toBe(true);
    expect(button(name).getAttribute('aria-pressed')).toBe('true');
  });
});

test.each([
  ['Bulleted list', 'bulletList'],
  ['Numbered list', 'orderedList'],
])('%s makes a list and shows it', async (name, node) => {
  const { editor } = await setup();
  select(editor, 2, 2);
  fireEvent.click(button(name));
  await waitFor(() => {
    expect(editor.getJSON().content?.[0]?.type).toBe(node);
    expect(button(name).getAttribute('aria-pressed')).toBe('true');
  });
});

test('Paragraph style names the current style and changes it', async () => {
  const { editor } = await setup();
  select(editor, 2, 2);
  expect(button(/^Paragraph style/).textContent).toContain('Normal text');
  fireEvent.click(button(/^Paragraph style/));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Heading 2' }));
  await waitFor(() => {
    expect(editor.isActive('heading', { level: 2 })).toBe(true);
    expect(button(/^Paragraph style/).textContent).toContain('Heading 2');
  });
});

test('More holds the rarer formats, opening below', async () => {
  const { editor } = await setup();
  select(editor, 7, 12);
  fireEvent.click(button('More'));
  expect(document.querySelector('.menu-popover')?.getAttribute('data-placement')).toBe('below');
  const names = screen
    .getAllByRole('menuitemcheckbox')
    .map((entry) => [entry.textContent, entry.getAttribute('aria-checked')]);
  expect(names).toEqual([
    ['Strikethrough', 'false'],
    ['Inline code', 'false'],
    ['Code block', 'false'],
    ['Blockquote', 'false'],
    ['Checklist', 'false'],
  ]);
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Strikethrough' }));
  await waitFor(() => {
    expect(editor.isActive('strike')).toBe(true);
  });
  fireEvent.click(button('More'));
  expect(
    screen.getByRole('menuitemcheckbox', { name: 'Strikethrough' }).getAttribute('aria-checked'),
  ).toBe('true');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Horizontal rule' }));
  await waitFor(() => {
    expect(editor.getJSON().content?.some((node) => node.type === 'horizontalRule')).toBe(true);
  });
});

test('colors run the commands', async () => {
  const { editor } = await setup();
  select(editor, 7, 12);
  fireEvent.click(button('Text color'));
  fireEvent.click(screen.getByRole('radio', { name: 'Red' }));
  await waitFor(() => {
    expect(editor.getAttributes('textStyle')['color']).toBe('preset:red');
  });
  act(() => {
    editor.commands.setHighlightColor('preset:blue');
  });
  fireEvent.click(button('Highlight'));
  fireEvent.click(screen.getByRole('button', { name: 'None' }));
  await waitFor(() => {
    expect(editor.isActive('highlight')).toBe(false);
  });
});

test('arrow keys move along the toolbar', async () => {
  const { toolbar } = await setup();
  const focusable = within(toolbar)
    .getAllByRole('button')
    .filter((control) => control.tabIndex === 0);
  expect(focusable.map((control) => control.getAttribute('aria-label'))).toEqual([
    'Paragraph style: Normal text',
  ]);
  act(() => {
    button('Bold').focus();
  });
  fireEvent.keyDown(button('Bold'), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(button('Italic'));
  expect(button('Italic').tabIndex).toBe(0);
  expect(button('Bold').tabIndex).toBe(-1);
  fireEvent.keyDown(button('Italic'), { key: 'End' });
  expect(document.activeElement).toBe(button('More'));
  fireEvent.keyDown(button('More'), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(button(/^Paragraph style/));
  fireEvent.keyDown(button(/^Paragraph style/), { key: 'Home' });
  expect(document.activeElement).toBe(button(/^Paragraph style/));
});

test('Mod+K in the editor opens the link popover', async () => {
  const { editor } = await setup();
  fireEvent.keyDown(editor.view.dom, { key: 'k', ctrlKey: true });
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Link address' }));
  });
});

test('the link button opens the link popover', async () => {
  await setup();
  fireEvent.click(button('Link'));
  expect(screen.getByRole('dialog', { name: 'Link' })).toBeDefined();
  expect(button('Link').getAttribute('aria-expanded')).toBe('true');
});

test('announces shortcuts', async () => {
  await setup();
  expect(button('Bold').getAttribute('aria-keyshortcuts')).toBe('Control+B Meta+B');
  expect(button('Link').getAttribute('aria-keyshortcuts')).toBe('Control+K Meta+K');
  expect(button('Highlight').getAttribute('aria-keyshortcuts')).toBe(
    'Control+Shift+H Meta+Shift+H',
  );
});

describe('on a phone', () => {
  beforeEach(() => {
    installMatchMedia(false, 375);
    const viewport = Object.assign(new EventTarget(), { height: 400, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(700);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Runs pending animation frames, where the bar checks where focus went. */
  const nextFrame = () =>
    act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

  test('sits at the bottom, shown while editing', async () => {
    const { toolbar, editor } = await setup();
    expect(toolbar.dataset.variant).toBe('bottom');
    expect(toolbar.hidden).toBe(true);
    act(() => {
      editor.view.dom.focus();
    });
    await waitFor(() => {
      expect(toolbar.hidden).toBe(false);
    });
  });

  test('stays shown when focus moves from the editor into the toolbar', async () => {
    const { toolbar, editor } = await setup();
    act(() => {
      editor.view.dom.focus();
    });
    await waitFor(() => {
      expect(toolbar.hidden).toBe(false);
    });
    act(() => {
      screen.getByRole('button', { name: 'Bold' }).focus();
    });
    await nextFrame();
    expect(toolbar.hidden).toBe(false);
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await nextFrame();
    expect(toolbar.hidden).toBe(true);
  });

  test('stays shown while a color sheet is open', async () => {
    const { toolbar, editor } = await setup();
    act(() => {
      editor.view.dom.focus();
    });
    await waitFor(() => {
      expect(toolbar.hidden).toBe(false);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Text color' }));
    await nextFrame();
    expect(screen.getByRole('dialog', { name: 'Text color' }).dataset.variant).toBe('sheet');
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await nextFrame();
    expect(toolbar.hidden).toBe(false);
  });

  test('sets the keyboard inset', async () => {
    const { toolbar } = await setup();
    expect(toolbar.style.getPropertyValue('--toolbar-inset')).toBe('300px');
  });
});

test('More has a tooltip with its name', async () => {
  await setup();
  expect(button('More').getAttribute('title')).toBe('More');
});

test('the style button names a code block', async () => {
  const { editor } = await setup();
  select(editor, 2, 2);
  act(() => {
    editor.commands.toggleCodeBlock();
  });
  await waitFor(() => {
    expect(button(/^Paragraph style/).getAttribute('aria-label')).toBe(
      'Paragraph style: Code block',
    );
  });
  expect(button(/^Paragraph style/).textContent).toContain('Code block');
});

test('the link button opens a dialog and is not a toggle', async () => {
  const { editor } = await setup();
  act(() => {
    editor
      .chain()
      .setTextSelection({ from: 7, to: 12 })
      .setLink({ href: 'https://a.example' })
      .run();
  });
  select(editor, 8, 8);
  await waitFor(() => {
    expect(button('Link').dataset['active']).toBe('true');
  });
  expect(button('Link').hasAttribute('aria-pressed')).toBe(false);
  expect(button('Link').getAttribute('aria-haspopup')).toBe('dialog');
});

describe('Comment', () => {
  const comment = (blocked = false) => ({ onComment: vi.fn(), blocked });

  test('ends the link group, with its shortcut', async () => {
    const onComment = comment();
    const { toolbar } = await setup('Hello world', { comment: onComment });
    const names = within(toolbar)
      .getAllByRole('button')
      .map((control) => control.getAttribute('aria-label'));
    expect(names.slice(-3)).toEqual(['Link', 'Comment', 'More']);
    expect(button('Comment').getAttribute('aria-keyshortcuts')).toBe('Control+Alt+M Meta+Alt+M');
  });

  test('is disabled without a selection of text, and runs with one', async () => {
    const onComment = comment();
    const { editor } = await setup('Hello world', { comment: onComment });
    select(editor, 2, 2);
    await waitFor(() => {
      expect(button('Comment').getAttribute('aria-disabled')).toBe('true');
    });
    select(editor, 1, 6);
    await waitFor(() => {
      expect(button('Comment').getAttribute('aria-disabled')).toBe('false');
    });
    fireEvent.click(button('Comment'));
    expect(onComment.onComment).toHaveBeenCalled();
  });

  test('is disabled after a content error, whatever is selected', async () => {
    const blocked = comment(true);
    const { editor } = await setup('Hello world', { comment: blocked });
    select(editor, 1, 6);
    await waitFor(() => {
      expect(button('Comment').getAttribute('aria-disabled')).toBe('true');
    });
    fireEvent.click(button('Comment'));
    expect(blocked.onComment).not.toHaveBeenCalled();
  });

  test('a commenter sees a toolbar with only Comment, which arrows stay on', async () => {
    const { toolbar } = await setup('Hello world', { comment: comment(), commentOnly: true });
    const controls = within(toolbar).getAllByRole('button');
    expect(controls.map((control) => control.getAttribute('aria-label'))).toEqual(['Comment']);
    expect(button('Comment').tabIndex).toBe(0);
    act(() => {
      button('Comment').focus();
    });
    fireEvent.keyDown(button('Comment'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Comment'));
  });

  test('arrow keys reach Comment between Link and More', async () => {
    await setup('Hello world', { comment: comment() });
    act(() => {
      button('Link').focus();
    });
    fireEvent.keyDown(button('Link'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Comment'));
    fireEvent.keyDown(button('Comment'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('More'));
  });

  test('on a phone, the commenter’s bar shows without editing', async () => {
    installMatchMedia(false, 375);
    const { toolbar } = await setup('Hello world', { comment: comment(), commentOnly: true });
    expect(toolbar.hidden).toBe(false);
  });
});
