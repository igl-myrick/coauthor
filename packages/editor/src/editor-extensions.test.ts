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
