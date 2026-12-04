import type { AnyExtension } from '@tiptap/core';
import { expect, it } from 'vitest';
import { contentExtensions, contentSchema } from './content-extensions';
import { EVERY_FEATURE_DOC } from './test-fixtures';

/** The configured heading levels, read from the StarterKit inside `contentExtensions`. */
function headingLevels(extensions: AnyExtension[]): unknown {
  const starterKit = extensions.find((e) => e.name === 'starterKit');
  const options = starterKit?.options as { heading?: { levels?: unknown } } | undefined;
  return options?.heading?.levels;
}

// Backward compatibility (CLAUDE.md "Collaboration rules"): adding nodes, marks or optional
// attributes is fine; renaming or removing any of these needs an approved migration plan.
// Change this test only to add.
it('has exactly the V1 nodes', () => {
  expect(Object.keys(contentSchema.nodes).sort()).toEqual([
    'blockquote',
    'bulletList',
    'codeBlock',
    'doc',
    'hardBreak',
    'heading',
    'horizontalRule',
    'listItem',
    'orderedList',
    'paragraph',
    'taskItem',
    'taskList',
    'text',
  ]);
});

it('has exactly the V1 marks', () => {
  expect(Object.keys(contentSchema.marks).sort()).toEqual([
    'bold',
    'code',
    'highlight',
    'italic',
    'link',
    'strike',
    'textStyle',
    'underline',
  ]);
});

it('gives textStyle and highlight a color that defaults to null', () => {
  expect(contentSchema.marks.textStyle?.spec.attrs?.color?.default).toBeNull();
  expect(contentSchema.marks.highlight?.spec.attrs?.color?.default).toBeNull();
});

it('accepts a document using every node, mark and color kind', () => {
  expect(() => contentSchema.nodeFromJSON(EVERY_FEATURE_DOC).check()).not.toThrow();
});

it('offers headings 1 to 3 only', () => {
  // ProseMirror's check() does not validate attribute values, so assert the configured option.
  expect(headingLevels(contentExtensions)).toEqual([1, 2, 3]);
});

it('parses preset-colored spans as textStyle', () => {
  const tags = contentSchema.marks.textStyle?.spec.parseDOM?.map(
    (rule) => 'tag' in rule && rule.tag,
  );
  expect(tags).toContain('span[data-text-color]');
});
