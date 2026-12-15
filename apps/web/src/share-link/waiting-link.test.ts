import { expect, test } from 'vitest';
import { memoryStorage } from '../test/render-app';
import { createWaitingLink, tokenFrom } from './waiting-link';

const TOKEN = 'k3J_-abcdefghijklmnopqrstuvwxyzABCDEFGHIJ01';

test('the test token is as long as a real one', () => {
  expect(TOKEN).toHaveLength(43);
});

test.each([
  TOKEN,
  `#${TOKEN}`,
  `#${TOKEN}).`,
  `#${TOKEN}%20`,
  `#${TOKEN}>`,
  `#${TOKEN}_`,
  `#${TOKEN}-`,
])('%s holds the whole token', (hash) => {
  expect(tokenFrom(hash)).toBe(TOKEN);
});

test.each(['', '#', `#${TOKEN.slice(1)}`, '#error=access_denied'])(
  '"%s" holds no whole token',
  (hash) => {
    expect(tokenFrom(hash)).toBeNull();
  },
);

test('a link kept in the tab is there after the page loads again', () => {
  const storage = memoryStorage();
  createWaitingLink(storage).keep('first');
  const reloaded = createWaitingLink(storage);
  expect(reloaded.read()).toBe('first');
  reloaded.keep('second');
  expect(createWaitingLink(storage).read()).toBe('second');
});

test('clearing forgets the link and the wish to choose an account', () => {
  const storage = memoryStorage();
  const link = createWaitingLink(storage);
  link.keep('first');
  link.askForAccount();
  expect(createWaitingLink(storage).asksForAccount()).toBe(true);
  link.clear();
  expect(link.read()).toBeNull();
  expect(link.asksForAccount()).toBe(false);
  expect(storage).toHaveLength(0);
});

const refuse = (): never => {
  throw new DOMException('denied', 'SecurityError');
};
const blocked = {
  length: 0,
  clear: refuse,
  getItem: refuse,
  key: refuse,
  removeItem: refuse,
  setItem: refuse,
} as Storage;

test.each([
  ['no storage', null],
  ['storage that refuses', blocked],
])('with %s, the link lasts as long as the page', (_, storage) => {
  const link = createWaitingLink(storage);
  expect(link.read()).toBeNull();
  link.keep('first');
  link.askForAccount();
  expect(link.read()).toBe('first');
  expect(link.asksForAccount()).toBe(true);
  link.clear();
  expect(link.read()).toBeNull();
});

test('anything else found in the storage is not a link', () => {
  const storage = memoryStorage();
  for (const junk of ['not json', 'null', '{"token":7}', '[]']) {
    storage.setItem('coauthor:share-link', junk);
    expect(createWaitingLink(storage).read()).toBeNull();
  }
});
