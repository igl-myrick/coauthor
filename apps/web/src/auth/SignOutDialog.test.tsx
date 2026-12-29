import { uuidv7 } from '@coauthor/shared';
import type { DocumentAtRisk } from '@coauthor/sync';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { SignOutDialog } from './SignOutDialog';

const changed = (title: string): DocumentAtRisk => ({
  documentId: uuidv7(),
  title,
  onlyHere: false,
  rejected: false,
  setAside: false,
  trashed: false,
  refused: false,
  unsent: true,
});
const onlyHere = (title: string): DocumentAtRisk => ({ ...changed(title), onlyHere: true });
const setAside = (title: string): DocumentAtRisk => ({
  ...changed(title),
  setAside: true,
  unsent: false,
});
const inTrash = (title: string): DocumentAtRisk => ({ ...setAside(title), trashed: true });
const refused = (title: string): DocumentAtRisk => ({
  ...changed(title),
  refused: true,
  unsent: false,
});
const gone = (): DocumentAtRisk => ({ ...changed(''), title: null });

function open(documents: DocumentAtRisk[]) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(<SignOutDialog documents={documents} onConfirm={onConfirm} onCancel={onCancel} />);
  return { onConfirm, onCancel, dialog: screen.getByRole('alertdialog') };
}

const itemsOf = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);

const ONLY_HERE = 'These documents are only on this device. Signing out deletes them for good:';
const CHANGED =
  'Changes to these documents may not have uploaded. Signing out loses those changes:';

const SET_ASIDE_ONE =
  'You have unsaved changes set aside from this document. Signing out loses them:';
const SET_ASIDE_MORE =
  'You have unsaved changes set aside from these documents. Signing out loses them:';

const IN_TRASH_ONE =
  "You have unsaved changes set aside from this document. It's in Trash, so you can only save them if it's restored. Signing out loses them:";
const IN_TRASH_MORE =
  "You have unsaved changes set aside from these documents. They're in Trash, so you can only save them if they're restored. Signing out loses them:";
const REFUSED_ONE =
  "Your changes to this document couldn't be saved, because your role was changed:";
const REFUSED_MORE =
  "Your changes to these documents couldn't be saved, because your role was changed:";

test.each([
  ['set aside in Trash', IN_TRASH_ONE, IN_TRASH_MORE, inTrash],
  ['refused', REFUSED_ONE, REFUSED_MORE, refused],
])('one document, then several: %s', (_, one, more, make) => {
  open([make('Trip plan')]);
  expect(itemsOf(one)).toEqual(['Trip plan']);
  expect(screen.getAllByRole('list')).toHaveLength(1);
  cleanup();
  open([make('Zebra'), make('apple')]);
  expect(itemsOf(more)).toEqual(['apple', 'Zebra']);
  expect(screen.getAllByRole('list')).toHaveLength(1);
});

test('a document in Trash with unsent changes, changes set aside and refused ones is in each part', () => {
  open([{ ...inTrash('Trip plan'), unsent: true, refused: true }]);
  for (const intro of [
    'Changes to this document may not have uploaded. Signing out loses those changes:',
    IN_TRASH_ONE,
    REFUSED_ONE,
  ]) {
    expect(itemsOf(intro)).toEqual(['Trip plan']);
  }
  expect(screen.getAllByRole('list')).toHaveLength(3);
});

test('with only refused changes there is nothing left to lose, and the button says so', () => {
  const { onConfirm } = open([refused('Trip plan'), refused('Zebra')]);
  const confirm = screen.getByRole('button', { name: 'Sign out' });
  expect(confirm.dataset.tone).toBeUndefined();
  fireEvent.click(confirm);
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

test.each([
  ['unsent changes', changed],
  ['changes set aside', setAside],
  ['a document left', gone],
])('refused changes and %s: the button still warns', (_, make) => {
  open([refused('Trip plan'), make('Other')]);
  expect(screen.getByRole('button', { name: 'Sign out anyway' }).dataset.tone).toBe('danger');
});

test('one document with changes set aside, listed on its own', () => {
  open([setAside('Trip plan')]);
  expect(itemsOf(SET_ASIDE_ONE)).toEqual(['Trip plan']);
  expect(screen.getAllByRole('list')).toHaveLength(1);
});

test('several with changes set aside; one with unsent changes too is in both lists', () => {
  open([setAside('Zebra'), { ...changed('apple'), setAside: true }]);
  expect(itemsOf(SET_ASIDE_MORE)).toEqual(['apple', 'Zebra']);
  expect(
    itemsOf('Changes to this document may not have uploaded. Signing out loses those changes:'),
  ).toEqual(['apple']);
});

test('one document that is only here', () => {
  open([onlyHere('Budget')]);
  expect(screen.getByRole('alertdialog', { name: 'Sign out?' })).toBeDefined();
  expect(itemsOf('This document is only on this device. Signing out deletes it for good:')).toEqual(
    ['Budget'],
  );
  expect(screen.getAllByRole('list')).toHaveLength(1);
});

test('one document with changes', () => {
  open([changed('Trip plan')]);
  expect(screen.getByRole('alertdialog', { name: 'Sign out?' })).toBeDefined();
  expect(
    itemsOf('Changes to this document may not have uploaded. Signing out loses those changes:'),
  ).toEqual(['Trip plan']);
  expect(screen.getAllByRole('list')).toHaveLength(1);
});

test.each([
  [
    1,
    "You left or deleted 1 document forever, but that hasn't synced yet. If you sign out now, it may come back.",
  ],
  [
    2,
    "You left or deleted 2 documents forever, but that hasn't synced yet. If you sign out now, they may come back.",
  ],
])('%i left or deleted', (count, text) => {
  open(Array.from({ length: count }, gone));
  expect(screen.getByRole('alertdialog', { name: 'Sign out?' })).toBeDefined();
  expect(screen.getByText(text)).toBeDefined();
  expect(screen.queryByRole('list')).toBeNull();
});

test('every part together, each list in order, all of it in the description', () => {
  const { dialog } = open([
    changed('Zebra'),
    gone(),
    onlyHere('Meeting notes'),
    changed('apple'),
    onlyHere('Budget'),
  ]);
  expect(screen.getByRole('alertdialog', { name: 'Sign out?' })).toBe(dialog);
  expect(itemsOf(ONLY_HERE)).toEqual(['Budget', 'Meeting notes']);
  expect(itemsOf(CHANGED)).toEqual(['apple', 'Zebra']);
  const description = document.getElementById(dialog.getAttribute('aria-describedby') ?? '');
  const text = description?.textContent ?? '';
  const order = ['Budget', 'apple', 'You left or deleted 1'].map((part) => text.indexOf(part));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test('all six parts at once, each title only in its own list', () => {
  const { dialog } = open([
    refused('Diary'),
    inTrash('Old plan'),
    setAside('Trip plan'),
    changed('Zebra'),
    gone(),
    onlyHere('Meeting notes'),
    setAside('Recipes'),
    changed('apple'),
    gone(),
    onlyHere('Budget'),
  ]);
  expect(itemsOf(ONLY_HERE)).toEqual(['Budget', 'Meeting notes']);
  expect(itemsOf(CHANGED)).toEqual(['apple', 'Zebra']);
  expect(itemsOf(SET_ASIDE_MORE)).toEqual(['Recipes', 'Trip plan']);
  expect(itemsOf(IN_TRASH_ONE)).toEqual(['Old plan']);
  expect(itemsOf(REFUSED_ONE)).toEqual(['Diary']);
  expect(screen.getAllByRole('list')).toHaveLength(5);
  const description = document.getElementById(dialog.getAttribute('aria-describedby') ?? '');
  const text = description?.textContent ?? '';
  const intros = [
    ONLY_HERE,
    CHANGED,
    SET_ASIDE_MORE,
    IN_TRASH_ONE,
    REFUSED_ONE,
    'You left or deleted 2 documents forever',
  ];
  const order = intros.map((intro) => text.indexOf(intro));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test('changes and a left document', () => {
  open([gone(), changed('Trip plan')]);
  expect(screen.getByRole('listitem').textContent).toBe('Trip plan');
  expect(screen.getByText(/^You left or deleted 1 document forever/)).toBeDefined();
});

test('each part names five, then counts the rest', () => {
  const titles = ['A', 'B', 'C', 'D', 'E', 'F'];
  open([...titles.map(onlyHere), ...titles.map(changed), changed('G'), changed('H')]);
  expect(itemsOf(ONLY_HERE)).toEqual(['A', 'B', 'C', 'D', 'E', 'and 1 more']);
  expect(itemsOf(CHANGED)).toEqual(['A', 'B', 'C', 'D', 'E', 'and 3 more']);
});

test('five are all named', () => {
  open(['A', 'B', 'C', 'D', 'E'].map(changed));
  expect(itemsOf(CHANGED)).toEqual(['A', 'B', 'C', 'D', 'E']);
});

test('a blank title reads as the app shows it', () => {
  open([changed(' '), changed('Trip plan')]);
  expect(itemsOf(CHANGED)).toEqual(['Trip plan', 'Untitled document']);
});

test('focus starts on Cancel; the buttons answer', () => {
  const { onConfirm, onCancel } = open([changed('Trip plan')]);
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  expect(document.activeElement).toBe(cancel);
  fireEvent.click(cancel);
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onConfirm).not.toHaveBeenCalled();
  const confirm = screen.getByRole('button', { name: 'Sign out anyway' });
  expect(confirm.dataset.tone).toBe('danger');
  fireEvent.click(confirm);
  expect(onConfirm).toHaveBeenCalledTimes(1);
});
