// @vitest-environment jsdom
// Comments whose text, or that themselves, the server refused (refused edits design, §3 and §4).
import { afterEach, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  addReply,
  countRefusedComments,
  createThread,
  deleteComment,
  anchorIn,
  anchorFor,
  editComment,
  readThreads,
  restoreAnchors,
  sameComments,
  settleRefusedAnchors,
} from './comments';
import { CONTENT_FIELD } from './content-extensions';
import { device, send, syncAll, type Device } from './test/comment-devices';

const devices: Device[] = [];

afterEach(() => {
  for (const opened of devices.splice(0)) opened.destroy();
});

function open(content?: string): Device {
  const opened = device(content === undefined ? {} : { content });
  devices.push(opened);
  return opened;
}

/** The server's device, and Ben's with the same content. */
function start(content: string): { server: Device; ben: Device } {
  const server = open(content);
  const ben = open();
  syncAll([server, ben]);
  return { server, ben };
}

/** Settles Ben's threads. The helper comments as 'ana', so that is who he is here. */
const settleAll = (ben: Device, server: Device, userId = 'ana') =>
  settleRefusedAnchors(ben.comments, ben.content, server.content, userId);
/** How many it settled. */
const settle = (...args: Parameters<typeof settleAll>) => settleAll(...args).length;

const anchorOf = (on: Device, threadId = 'thread') =>
  readThreads(on.comments).find(({ id }) => id === threadId)?.anchor;

const type = (on: Device, after: string, text: string) =>
  on.editor.commands.insertContentAt(on.find(after).to, text);
const heading = (on: Device, phrase: string) =>
  on.editor.chain().setTextSelection(on.find(phrase).from).setHeading({ level: 1 }).run();

describe('settleRefusedAnchors', () => {
  test.each<[string, string, (ben: Device) => void, string, string]>([
    [
      'text that never arrived is detached',
      '<p>one</p>',
      (ben) => type(ben, 'one', ' new words'),
      'new words',
      'detached',
    ],
    [
      'a phrase partly refused keeps the rest',
      '<p>kept</p>',
      (ben) => type(ben, 'kept', ' more'),
      'kept more',
      'kept',
    ],
    [
      'split text goes back to the original words',
      '<p>one two</p>',
      (ben) => ben.editor.chain().setTextSelection(ben.find('two').from).splitBlock().run(),
      'two',
      'two',
    ],
    ['restyled text does too', '<p>one</p>', (ben) => heading(ben, 'one'), 'one', 'one'],
  ])('%s', (_, content, edit, phrase, after) => {
    const { server, ben } = start(content);
    edit(ben);
    ben.comment(phrase);
    send('comments', ben, server);
    expect(server.shows()).toBe('waiting');

    expect(settle(ben, server)).toBe(1);
    send('comments', ben, server);
    expect(server.shows()).toBe(after);
    expect(settle(ben, server)).toBe(0);
  });

  test('refused words inside a restyled phrase leave the original words, in order', () => {
    const { server, ben } = start('<p>one two</p>');
    type(ben, 'one', ' and');
    heading(ben, 'one');
    ben.comment('one and two');
    settle(ben, server);
    send('comments', ben, server);
    expect(server.shows()).toBe('one two');
    // The refused letters were all there was between them, so they are one run again.
    expect(anchorOf(ben)).toHaveLength(3);
  });

  test('text moved twice goes back to the original letters', () => {
    const { server, ben } = start('<p>one two</p>');
    const anchorHere = () => anchorFor(ben.editor.state, ben.find('two'));
    const original = anchorHere();
    ben.editor.chain().setTextSelection(ben.find('two').from).splitBlock().run();
    const afterSplit = anchorHere();
    heading(ben, 'two');
    ben.comment('two');
    // Each edit made a copy with new letters, so this takes both moves to follow back.
    expect(afterSplit).not.toEqual(original);
    expect(anchorOf(ben)).not.toEqual(afterSplit);
    send('comments', ben, server);
    expect(server.shows()).toBe('waiting');

    expect(settle(ben, server)).toBe(1);
    expect(anchorOf(ben)).toEqual(original);
    send('comments', ben, server);
    expect(server.shows()).toBe('two');
  });

  test('of several copies the server has, one is named', () => {
    const { server, ben } = start('<p>one</p>');
    heading(server, 'one');
    syncAll([server, ben]);
    ben.editor.chain().setTextSelection(ben.find('one').from).setParagraph().run();
    ben.comment('one');
    expect(settle(ben, server)).toBe(1);
    send('comments', ben, server);
    expect(server.shows()).toBe('one');
    expect(anchorOf(ben)).toHaveLength(3);
  });

  test('every thread is settled in one transaction', () => {
    const { server, ben } = start('<p>one</p>');
    type(ben, 'one', ' new words');
    ben.comment('new');
    ben.comment('words', 'other');
    let updates = 0;
    ben.comments.on('update', () => (updates += 1));
    expect(settle(ben, server)).toBe(2);
    expect(updates).toBe(1);
  });

  /** Settling returns 0 and leaves the comments doc exactly as it was. */
  function expectUntouched(ben: Device, server: Device, userId?: string): void {
    const before = Y.encodeStateAsUpdate(ben.comments);
    expect(settle(ben, server, userId)).toBe(0);
    expect(Y.encodeStateAsUpdate(ben.comments)).toEqual(before);
  }

  test("another person's thread is left alone", () => {
    const { server, ben } = start('<p>one</p>');
    type(ben, 'one', ' new words');
    ben.comment('new words');
    expectUntouched(ben, server, 'ben');
  });

  test('a thread on text the server has is left alone', () => {
    const { server, ben } = start('<p>one two</p>');
    type(ben, 'two', ' new words');
    ben.comment('two');
    expectUntouched(ben, server);
  });

  test('a thread waiting here too is left alone', () => {
    const { server, ben } = start('<p>one</p>');
    const other = open();
    syncAll([server, ben, other]);
    type(other, 'one', ' elsewhere');
    other.comment('one elsewhere');
    send('comments', other, ben);
    expect(ben.shows()).toBe('waiting');
    expectUntouched(ben, server);
  });

  test('an empty server doc changes nothing', () => {
    const server = open();
    const ben = open('<p>one</p>');
    ben.comment('one');
    expectUntouched(ben, server);
  });

  test('no more than 500 runs', () => {
    // Every other letter is deleted, so each one left is a run of its own. Ben's copy is one run.
    const { server, ben } = start(`<p>${'ax'.repeat(600)}</p>`);
    const paragraph = server.content.getXmlFragment(CONTENT_FIELD).get(0) as Y.XmlElement;
    const text = paragraph.get(0) as Y.XmlText;
    server.content.transact(() => {
      for (let index = 1199; index > 0; index -= 2) text.delete(index, 1);
    });
    syncAll([server, ben]);
    heading(ben, 'a');
    ben.comment('a'.repeat(600));
    expect(anchorOf(ben)).toHaveLength(3);

    expect(settle(ben, server)).toBe(1);
    expect(anchorOf(ben)).toHaveLength(1500);
    send('comments', ben, server);
    // From the first letter to the last: the runs left out are in the middle.
    expect(server.shows()).toBe('a'.repeat(600));
  });
});

describe('anchorIn', () => {
  /** An anchor for text on Ben's device, posted after a reset: on a device with the server's content. */
  function postedAfterReset(content: string, edit: (ben: Device) => void, phrase: string) {
    const { server, ben } = start(content);
    edit(ben);
    const anchor = anchorFor(ben.editor.state, ben.find(phrase));
    if (anchor === null) throw new Error('no anchor');
    const after = open();
    send('content', server, after);
    createThread(after.comments, {
      id: 'thread',
      commentId: 'first',
      authorId: 'ana',
      body: 'Why?',
      anchor: anchorIn(after.editor.state, anchor),
      quote: phrase,
    });
    send('comments', after, server);
    return { server, anchor, after };
  }

  test.each<[string, string, string]>([
    ['refused text alone is detached', 'new words', 'detached'],
    ['a phrase partly refused keeps the rest', 'one new', 'one'],
  ])('%s', (_, phrase, shows) => {
    const { server, after } = postedAfterReset(
      '<p>one</p>',
      (ben) => type(ben, 'one', ' new words'),
      phrase,
    );
    expect(after.shows()).toBe(shows);
    expect(server.shows()).toBe(shows);
  });

  test('text of the open content keeps its anchor, also once it is deleted', () => {
    const { ben } = start('<p>one two</p>');
    type(ben, 'one', ' and');
    heading(ben, 'one');
    const range = ben.find('one and two');
    const anchor = anchorFor(ben.editor.state, range) ?? [];
    expect(anchorIn(ben.editor.state, anchor)).toBe(anchor);
    ben.editor.commands.deleteRange(range);
    expect(anchorIn(ben.editor.state, anchor)).toBe(anchor);
  });

  test('with nothing in the content to name, the anchor stays', () => {
    const anchor = [1, 0, 1];
    const empty = open();
    expect(empty.content.store.clients.size).toBe(0);
    expect(anchorIn(empty.editor.state, anchor)).toBe(anchor);
  });
});

describe('restoreAnchors', () => {
  test('puts back every anchor that was settled, in one transaction', () => {
    const { server, ben } = start('<p>one</p>');
    type(ben, 'one', ' new words');
    ben.comment('one new');
    ben.comment('words', 'other');
    const before = [anchorOf(ben), anchorOf(ben, 'other')];
    const settled = settleAll(ben, server);
    expect([anchorOf(ben), anchorOf(ben, 'other')]).not.toEqual(before);
    let updates = 0;
    ben.comments.on('update', () => (updates += 1));

    restoreAnchors(ben.comments, settled);

    expect([anchorOf(ben), anchorOf(ben, 'other')]).toEqual(before);
    expect(updates).toBe(1);
  });

  test('leaves an anchor changed since, and a thread that is gone', () => {
    const { server, ben } = start('<p>one</p>');
    type(ben, 'one', ' new words');
    ben.comment('new');
    ben.comment('words', 'gone');
    const settled = settleAll(ben, server);
    const threads = ben.comments.getMap('threads');
    (threads.get('thread') as Y.Map<unknown>).set('anchor', [1, 0, 1]);
    threads.delete('gone');

    restoreAnchors(ben.comments, settled);

    expect(anchorOf(ben)).toEqual([1, 0, 1]);
    expect(threads.has('gone')).toBe(false);
  });
});

describe('comments the server refused', () => {
  /** A thread on nothing in particular, which these don't look at. */
  const thread = (on: Y.Doc, id: string, authorId = 'ana') =>
    createThread(on, {
      id,
      commentId: `${id}-first`,
      authorId,
      body: 'Hello',
      anchor: [1, 0, 1],
      quote: 'a',
    });

  function synced(): { local: Y.Doc; server: Y.Doc } {
    const server = new Y.Doc();
    thread(server, 'old');
    const local = new Y.Doc();
    Y.applyUpdate(local, Y.encodeStateAsUpdate(server));
    return { local, server };
  }

  test('only new ones that are still there are counted', () => {
    const { local, server } = synced();
    thread(local, 'new');
    addReply(local, 'old', { id: 'reply', authorId: 'ana', body: 'Second' });
    addReply(local, 'old', { id: 'gone', authorId: 'ana', body: 'Third' });
    deleteComment(local, 'old', 'gone');
    editComment(local, 'old', 'old-first', 'Edited');
    expect(countRefusedComments(local, server, 'ana')).toBe(2);
  });

  test("another person's are not counted", () => {
    const { local, server } = synced();
    addReply(local, 'old', { id: 'reply', authorId: 'cam', body: 'Second' });
    expect(countRefusedComments(local, server, 'ana')).toBe(0);
  });

  test('one deleted on the server since is not new', () => {
    const { local, server } = synced();
    editComment(local, 'old', 'old-first', 'Edited');
    deleteComment(server, 'old', 'old-first');
    expect(countRefusedComments(local, server, 'ana')).toBe(0);
  });

  test('sameComments compares what is shown', () => {
    const { local, server } = synced();
    expect(sameComments(local, server)).toBe(true);
    addReply(local, 'old', { id: 'reply', authorId: 'ana', body: 'Second' });
    expect(sameComments(local, server)).toBe(false);
  });

  test('a thread made and deleted leaves the comments the same', () => {
    const { local, server } = synced();
    thread(local, 'new');
    deleteComment(local, 'new', 'new-first');
    expect(sameComments(local, server)).toBe(true);
  });
});
