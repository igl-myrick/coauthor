import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { createBaseKeeper } from './base-keeper';
import { warnUnlessClosing } from './warn-unless-closing';

vi.mock('./warn-unless-closing', () => ({ warnUnlessClosing: vi.fn() }));

let doc: Y.Doc;
let standing: 'in-step' | 'apart' | 'unknown';
let serverHasAll: boolean;
let keeper: ReturnType<typeof createBaseKeeper>;
const save = vi.fn<(state: Uint8Array) => Promise<void>>();
const remove = vi.fn<() => Promise<void>>();

const text = (of: Y.Doc) => of.getText('t').toJSON();
const add = (value: string) => {
  doc.getText('t').insert(doc.getText('t').length, value);
};
const become = (next: typeof standing) => {
  standing = next;
  keeper.check();
};
const start = () => {
  keeper = createBaseKeeper({
    doc,
    standing: () => standing,
    serverHasAll: () => serverHasAll,
    save,
    remove,
  });
  keeper.check();
};
/** Lets the saves and removes asked for so far run. */
const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};
/** The text of the last state saved. */
const saved = async () => {
  await settle();
  const state = save.mock.lastCall?.[0];
  if (state === undefined) return undefined;
  const of = new Y.Doc();
  Y.applyUpdate(of, state);
  return text(of);
};
/** Another person's ` remote`, as the server sends it. */
const receive = () => {
  const from = new Y.Doc();
  from.getText('t').insert(0, ' remote');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(from), 'server');
};

beforeEach(() => {
  vi.mocked(warnUnlessClosing).mockClear();
  save.mockReset().mockResolvedValue();
  remove.mockReset().mockResolvedValue();
  doc = new Y.Doc();
  add('hello');
  standing = 'apart';
  serverHasAll = true;
});

afterEach(() => {
  keeper.stop();
  doc.destroy();
});

test('the first edit made apart saves the content from before it', async () => {
  start();
  add(' world');
  expect(await saved()).toBe('hello');
});

test('a first edit that deletes still saves what it deleted', async () => {
  start();
  doc.getText('t').delete(0, 5);
  expect(text(doc)).toBe('');
  expect(await saved()).toBe('hello');
});

test('an edit that sets off another saves the content from before both', async () => {
  let setOff = false;
  doc.on('afterTransaction', () => {
    if (setOff) return;
    setOff = true;
    add('!');
  });
  start();
  add(' world');
  expect(text(doc)).toBe('hello world!');
  expect(await saved()).toBe('hello');
  expect(save).toHaveBeenCalledTimes(1);
});

test('only the first edit saves', async () => {
  start();
  add('1');
  add('2');
  add('3');
  await settle();
  expect(save).toHaveBeenCalledTimes(1);
});

test.each(['in-step', 'unknown'] as const)('nothing is saved while %s', async (now) => {
  standing = now;
  start();
  add(' world');
  await settle();
  expect(save).not.toHaveBeenCalled();
});

test("someone else's change saves nothing, and is in the base of a later edit", async () => {
  start();
  receive();
  await settle();
  expect(save).not.toHaveBeenCalled();
  add(' mine');
  expect(await saved()).toContain('remote');
  expect(await saved()).not.toContain('mine');
});

test('a transaction that changes nothing saves nothing', async () => {
  start();
  doc.transact(() => {});
  receive();
  add(' mine');
  expect(await saved()).toContain('remote');
  expect(save).toHaveBeenCalledTimes(1);
});

test('a drop with edits on their way saves at once', async () => {
  standing = 'in-step';
  serverHasAll = false;
  start();
  become('apart');
  expect(await saved()).toBe('hello');
  add(' world');
  await settle();
  expect(save).toHaveBeenCalledTimes(1);
});

test('a drop with nothing on its way waits for an edit', async () => {
  standing = 'in-step';
  start();
  become('apart');
  await settle();
  expect(save).not.toHaveBeenCalled();
  add(' world');
  expect(await saved()).toBe('hello');
});

test('getting in step removes it, and the next stretch saves a new one', async () => {
  start();
  add(' one');
  become('in-step');
  add(' two');
  await settle();
  expect(remove).toHaveBeenCalledTimes(1);
  become('apart');
  add(' three');
  expect(await saved()).toBe('hello one two');
  expect(save).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledTimes(1);
});

test('starting in step removes one left from before', async () => {
  standing = 'in-step';
  start();
  await settle();
  expect(remove).toHaveBeenCalledTimes(1);
});

test('a remove never overtakes a save still under way', async () => {
  const order: string[] = [];
  let finish = () => {};
  save.mockImplementation(async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    order.push('saved');
  });
  remove.mockImplementation(() => {
    order.push('removed');
    return Promise.resolve();
  });
  start();
  add(' world');
  become('in-step');
  await settle();
  expect(order).toEqual([]);
  finish();
  await settle();
  expect(order).toEqual(['saved', 'removed']);
});

test('a failed save is logged once, and the next remove still runs', async () => {
  const error = new Error('full');
  save.mockRejectedValue(error);
  start();
  add(' world');
  add('!');
  become('in-step');
  await settle();
  expect(warnUnlessClosing).toHaveBeenCalledTimes(1);
  expect(warnUnlessClosing).toHaveBeenCalledWith(expect.any(String), error);
  expect(remove).toHaveBeenCalledTimes(1);
});

test('a failed remove is logged once, and the next save still runs', async () => {
  const error = new Error('full');
  remove.mockRejectedValue(error);
  standing = 'in-step';
  start();
  become('apart');
  add(' world');
  expect(await saved()).toBe('hello');
  expect(warnUnlessClosing).toHaveBeenCalledTimes(1);
  expect(warnUnlessClosing).toHaveBeenCalledWith(expect.any(String), error);
});

test('in step, it is removed again once the server has an edit it lacked', async () => {
  standing = 'in-step';
  start();
  await settle();
  expect(remove).toHaveBeenCalledTimes(1);
  // Another tab's edit, with the base that tab saved.
  serverHasAll = false;
  keeper.check();
  await settle();
  expect(remove).toHaveBeenCalledTimes(1);
  serverHasAll = true;
  keeper.check();
  keeper.check();
  await settle();
  expect(remove).toHaveBeenCalledTimes(2);
});

test('nothing is saved after stop', async () => {
  start();
  keeper.stop();
  add(' world');
  become('in-step');
  await settle();
  expect(save).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});
