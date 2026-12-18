import { expect, test } from 'vitest';
import { layoutCards } from './layout-cards';

test('cards that fit stay level with their text', () => {
  expect(
    layoutCards(
      [
        { id: 'a', top: 0, height: 50 },
        { id: 'b', top: 100, height: 50 },
      ],
      null,
      8,
    ),
  ).toEqual(
    new Map([
      ['a', 0],
      ['b', 100],
    ]),
  );
});

test('a card that would overlap the one before moves down', () => {
  const tops = layoutCards(
    [
      { id: 'a', top: 0, height: 80 },
      { id: 'b', top: 40, height: 50 },
      { id: 'c', top: 60, height: 10 },
    ],
    null,
    8,
  );
  expect([...tops.values()]).toEqual([0, 88, 146]);
});

test('the selected card stays level; those before it move up', () => {
  expect(
    layoutCards(
      [
        { id: 'a', top: 100, height: 80 },
        { id: 'b', top: 140, height: 50 },
        { id: 'c', top: 150, height: 50 },
      ],
      'b',
      8,
    ),
  ).toEqual(
    new Map([
      ['a', 52],
      ['b', 140],
      ['c', 198],
    ]),
  );
});

test('nothing goes above the top: then all are pushed down again', () => {
  const tops = layoutCards(
    [
      { id: 'a', top: 0, height: 80 },
      { id: 'b', top: 20, height: 50 },
    ],
    'b',
    8,
  );
  expect([...tops.values()]).toEqual([0, 88]);
});

test('a selected card that is not there changes nothing', () => {
  expect(layoutCards([{ id: 'a', top: 5, height: 5 }], 'gone', 8)).toEqual(new Map([['a', 5]]));
});
