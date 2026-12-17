import { getSchema } from '@tiptap/core';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { contentSchema } from './content-extensions';
import { editorExtensions } from './editor-extensions';

const editorSchema = () => getSchema(editorExtensions(new Y.Doc()));

test('builds the content schema', () => {
  const schema = editorSchema();
  expect(Object.keys(schema.nodes).sort()).toEqual(Object.keys(contentSchema.nodes).sort());
  expect(Object.keys(schema.marks).sort()).toEqual(Object.keys(contentSchema.marks).sort());
});

test('adds no node, mark or attribute', () => {
  const schema = editorSchema();
  for (const [name, type] of Object.entries(contentSchema.nodes)) {
    expect(Object.keys(schema.nodes[name]?.spec.attrs ?? {}).sort(), name).toEqual(
      Object.keys(type.spec.attrs ?? {}).sort(),
    );
  }
  for (const [name, type] of Object.entries(contentSchema.marks)) {
    expect(Object.keys(schema.marks[name]?.spec.attrs ?? {}).sort(), name).toEqual(
      Object.keys(type.spec.attrs ?? {}).sort(),
    );
  }
});

test('presence cursors add no node, mark or attribute', () => {
  const source = {
    clientId: 1,
    getStates: () => new Map<number, Record<string, unknown>>(),
    getLocalState: () => null,
    setLocalState: () => {},
    setLocalStateField: () => {},
    subscribe: () => () => {},
  };
  const withPresence = getSchema(
    editorExtensions(new Y.Doc(), {
      source,
      describe: () => ({ name: 'Unknown user', color: 'gray' }),
    }),
  );
  const without = editorSchema();
  expect(Object.keys(withPresence.nodes)).toEqual(Object.keys(without.nodes));
  expect(Object.keys(withPresence.marks)).toEqual(Object.keys(without.marks));
  for (const [name, type] of Object.entries(without.nodes)) {
    expect(Object.keys(withPresence.nodes[name]?.spec.attrs ?? {}), name).toEqual(
      Object.keys(type.spec.attrs ?? {}),
    );
  }
  for (const [name, type] of Object.entries(without.marks)) {
    expect(Object.keys(withPresence.marks[name]?.spec.attrs ?? {}), name).toEqual(
      Object.keys(type.spec.attrs ?? {}),
    );
  }
});

test('comment tracking adds no node, mark or attribute', () => {
  const tracked = getSchema(
    editorExtensions(new Y.Doc(), undefined, { comments: new Y.Doc(), mayRepair: () => true }),
  );
  const attributes = (schema: typeof tracked) =>
    Object.entries({ ...schema.nodes, ...schema.marks }).map(([name, type]) => [
      name,
      Object.keys(type.spec.attrs ?? {}),
    ]);
  expect(attributes(tracked)).toEqual(attributes(editorSchema()));
});
