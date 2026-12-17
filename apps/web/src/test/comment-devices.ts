// Devices for testing where comment threads are (comments design, 4.10b): each is an editor, a
// content doc and a comments doc, connected only when a test exchanges their updates.
import { editorExtensions } from '@coauthor/editor';
import {
  anchorFor,
  createThread,
  placeThread,
  quoteOf,
  readThreads,
  threadPlacements,
  type Range,
} from '@coauthor/editor/comments';
import { Editor, type JSONContent } from '@tiptap/react';
import * as Y from 'yjs';

export type Device = {
  readonly content: Y.Doc;
  readonly comments: Y.Doc;
  readonly editor: Editor;
  /** Where the first `phrase` is. Blocks run on: 'one' and 'two' in two blocks is 'onetwo'. */
  find(phrase: string): Range;
  /** Starts a thread on the first `phrase` in the document; gives its ID. */
  comment(phrase: string, threadId?: string): string;
  /** The highlighted text, or `detached` or `waiting`. */
  shows(threadId?: string): string;
  /** How often this device has rewritten anchors. */
  readonly repairs: number;
  destroy(): void;
};

export function device(
  options: {
    content?: JSONContent | string;
    /** Both docs' Yjs client ID, for runs that must repeat exactly. */
    clientId?: number;
    mayRepair?: () => boolean;
  } = {},
): Device {
  const content = new Y.Doc();
  const comments = new Y.Doc();
  if (options.clientId !== undefined) {
    content.clientID = options.clientId;
    comments.clientID = options.clientId;
  }
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(content, undefined, {
      comments,
      mayRepair: options.mayRepair ?? (() => true),
    }),
  });
  if (options.content !== undefined) editor.commands.setContent(options.content);

  let repairs = 0;
  // The tests' own writes have no origin, and what they exchange has 'remote'.
  comments.on('afterTransaction', ({ origin, changed }: Y.Transaction) => {
    if (origin !== null && origin !== 'remote' && changed.size > 0) repairs += 1;
  });

  const self: Device = {
    get repairs() {
      return repairs;
    },
    content,
    comments,
    editor,
    find(phrase) {
      let text = '';
      const positions: number[] = [];
      editor.state.doc.descendants((node, pos) => {
        for (let index = 0; index < (node.text?.length ?? 0); index++) positions.push(pos + index);
        text += node.text ?? '';
      });
      const at = text.indexOf(phrase);
      const from = positions[at];
      const last = positions[at + phrase.length - 1];
      if (from === undefined || last === undefined) throw new Error(`no "${phrase}" in "${text}"`);
      return { from, to: last + 1 };
    },
    comment(phrase, threadId = 'thread') {
      const range = self.find(phrase);
      const anchor = anchorFor(editor.state, range);
      if (anchor === null) throw new Error(`"${phrase}" has no anchor`);
      createThread(comments, {
        id: threadId,
        commentId: `${threadId}-first`,
        authorId: 'ana',
        body: `About ${phrase}`,
        anchor,
        quote: quoteOf(editor.state.doc, range),
      });
      return threadId;
    },
    shows(threadId = 'thread') {
      const thread = readThreads(comments).find(({ id }) => id === threadId);
      if (thread === undefined) throw new Error(`no thread ${threadId} on this device`);
      const place = placeThread(editor.state, thread);
      // What the plugin keeps is what the stored anchor says.
      const kept = threadPlacements(editor.state).get(threadId);
      if (JSON.stringify(kept) !== JSON.stringify(place)) {
        throw new Error(`tracking has ${JSON.stringify(kept)}, not ${JSON.stringify(place)}`);
      }
      return place.status === 'placed' ? quoteOf(editor.state.doc, place) : place.status;
    },
    destroy() {
      editor.destroy();
      content.destroy();
      comments.destroy();
    },
  };
  return self;
}

/** Sends what `from` has and `to` lacks, in one doc. */
export function send(kind: 'content' | 'comments', from: Device, to: Device): void {
  const update = Y.encodeStateAsUpdate(from[kind], Y.encodeStateVector(to[kind]));
  Y.applyUpdate(to[kind], update, 'remote');
}

/** Exchanges one doc, both ways. */
export function exchange(kind: 'content' | 'comments', a: Device, b: Device): void {
  send(kind, a, b);
  send(kind, b, a);
}

const states = (devices: Device[]) =>
  devices
    .flatMap(({ content, comments }) => [content, comments])
    .map((doc) => [...Y.encodeStateAsUpdate(doc)].join());

/** Exchanges everything between all of them until nothing changes. */
export function syncAll(devices: Device[]): void {
  let before: string[] = [];
  for (let round = 0; round < 10; round++) {
    for (const a of devices) {
      for (const b of devices) {
        if (a === b) continue;
        exchange('content', a, b);
        exchange('comments', a, b);
      }
    }
    const after = states(devices);
    if (after.every((state, index) => state === before[index])) return;
    before = after;
  }
  throw new Error('the devices never settled');
}

/** Ends the current undo step, so the next edit is undone on its own. */
export function newUndoStep({ editor }: Device): void {
  for (const plugin of editor.state.plugins) {
    const state = plugin.getState(editor.state) as
      { undoManager?: { stopCapturing?: () => void } } | undefined;
    state?.undoManager?.stopCapturing?.();
  }
}

/** The document the named edits are made to, with a thread on "brave new". */
export const THREE_LINES = '<p>First line</p><p>Hello brave new world</p><p>Last line</p>';

const at = (on: Device, phrase: string) => on.editor.chain().setTextSelection(on.find(phrase).from);

/** Edits that break an anchor unless it is repaired, and what is highlighted afterwards. */
export const EDITS: [name: string, edit: (on: Device) => void, shows: string][] = [
  ['Enter before it', (on) => at(on, 'brave').splitBlock().run(), 'brave new'],
  ['Enter inside it', (on) => at(on, 'new').splitBlock().run(), 'brave \nnew'],
  ['Enter after it', (on) => at(on, 'world').splitBlock().run(), 'brave new'],
  ['joined to the block above', (on) => at(on, 'Hello').joinBackward().run(), 'brave new'],
  ['made a heading', (on) => at(on, 'Hello').setHeading({ level: 1 }).run(), 'brave new'],
  ['made a list', (on) => at(on, 'Hello').toggleBulletList().run(), 'brave new'],
  [
    'Enter before it, and typing at the top',
    (on) => {
      at(on, 'brave').splitBlock().run();
      on.editor.commands.insertContentAt(1, 'Typed ');
    },
    'brave new',
  ],
  [
    'Enter before it, and typing inside it',
    (on) => {
      at(on, 'brave').splitBlock().run();
      on.editor.commands.insertContentAt(on.find('new').from, 'bold ');
    },
    'brave bold new',
  ],
  [
    'cut and pasted lower',
    (on) => {
      const from = on.find('Hello').from - 1;
      const paragraph = on.editor.state.doc.nodeAt(from);
      if (paragraph === null) throw new Error('expected a paragraph');
      on.editor.commands.deleteRange({ from, to: from + paragraph.nodeSize });
      on.editor.commands.insertContentAt(
        on.editor.state.doc.content.size,
        paragraph.toJSON() as JSONContent,
      );
    },
    'detached',
  ],
  ['deleted', (on) => on.editor.commands.deleteRange(on.find('brave new')), 'detached'],
];

const text = (value: string, ...marks: JSONContent[]): JSONContent => ({
  type: 'text',
  text: value,
  ...(marks.length === 0 ? {} : { marks: marks as { type: string }[] }),
});
const block = (type: string, ...content: JSONContent[]): JSONContent => ({ type, content });
const paragraph = (...content: JSONContent[]) => block('paragraph', ...content);

/** Every kind of block and mark, a line break and a rule. */
export const EVERY_KIND: JSONContent = block(
  'doc',
  { type: 'heading', attrs: { level: 1 }, content: [text('Title')] },
  paragraph(
    text('plain '),
    text('bold', { type: 'bold' }),
    text(' both', { type: 'bold' }, { type: 'italic' }),
    text(' under', { type: 'underline' }),
    text('struck', { type: 'strike' }),
    text('code', { type: 'code' }),
    { type: 'hardBreak' },
    text('link', { type: 'link', attrs: { href: 'https://a.example' } }),
    text(' red', { type: 'textStyle', attrs: { color: 'preset:red' } }),
    text(' lit 😀', { type: 'highlight' }),
  ),
  paragraph(),
  block(
    'bulletList',
    block(
      'listItem',
      paragraph(text('bullet')),
      block('orderedList', block('listItem', paragraph(text('nested')))),
    ),
  ),
  { type: 'horizontalRule' },
  block('taskList', {
    type: 'taskItem',
    attrs: { checked: true },
    content: [paragraph(text('done'))],
  }),
  block('blockquote', paragraph(text('quoted')), paragraph(text('twice'))),
  block('codeBlock', text('let a;\nlet b;')),
  paragraph(text('end')),
);
