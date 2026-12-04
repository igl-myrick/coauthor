import type { AnyExtension } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { CONTENT_SCHEMA_VERSION, contentExtensions, contentSchema } from './content-extensions';
import { EVERY_FEATURE_DOC } from './test-fixtures';

// The inventory tests below pin version 1 of the schema. Adding a node, mark or attribute means
// updating them AND incrementing CONTENT_SCHEMA_VERSION here and in content-extensions.ts, so
// outdated clients become read-only instead of destroying the addition (docs/adr/0004).
it('is schema version 1', () => {
  expect(CONTENT_SCHEMA_VERSION).toBe(1);
});

/** The configured heading levels, read from the StarterKit inside `contentExtensions`. */
function headingLevels(extensions: AnyExtension[]): unknown {
  const starterKit = extensions.find((e) => e.name === 'starterKit');
  const options = starterKit?.options as { heading?: { levels?: unknown } } | undefined;
  return options?.heading?.levels;
}

// Backward compatibility (CLAUDE.md "Collaboration rules"): renaming or removing any of these
// needs an approved migration plan. Adding one also bumps CONTENT_SCHEMA_VERSION (see above).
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

// Attribute names are part of stored documents too: renaming or dropping one loses data
// (e.g. checkbox state, link targets). Change this test only to add.
it('has exactly the V1 attributes on every node and mark', () => {
  const attrs = (spec: { attrs?: Record<string, unknown> | null }) =>
    Object.keys(spec.attrs ?? {}).sort();
  const inventory: Record<string, string[]> = {};
  for (const [name, type] of Object.entries(contentSchema.nodes)) {
    const keys = attrs(type.spec);
    if (keys.length > 0) inventory[`node:${name}`] = keys;
  }
  for (const [name, type] of Object.entries(contentSchema.marks)) {
    const keys = attrs(type.spec);
    if (keys.length > 0) inventory[`mark:${name}`] = keys;
  }
  expect(inventory).toEqual({
    'node:codeBlock': ['language'],
    'node:heading': ['level'],
    'node:orderedList': ['start', 'type'],
    'node:taskItem': ['checked'],
    'mark:link': ['class', 'href', 'rel', 'target', 'title'],
    'mark:textStyle': ['color'],
    'mark:highlight': ['color'],
  });
});

describe('pasted highlights', () => {
  // Google Docs marks highlights as <span style="background-color: …">, Word as
  // <span style="background: yellow">; neither uses <mark>.
  const styleRule = (property: string) => {
    const rule = contentSchema.marks.highlight?.spec.parseDOM?.find(
      (r) => 'style' in r && r.style === property,
    );
    if (rule === undefined || !('style' in rule) || rule.getAttrs === undefined) {
      throw new Error(`no ${property} rule on highlight`);
    }
    return rule.getAttrs as (value: string) => false | { color: string };
  };
  it.each(['background-color', 'background'])('parses %s as a custom highlight', (property) => {
    expect(styleRule(property)('#FF0')).toEqual({ color: '#ffff00' });
    expect(styleRule(property)('yellow')).toEqual({ color: '#ffff00' });
  });
  it.each(['transparent', 'inherit', 'url(x.png)', ''])('ignores background %j', (value) => {
    expect(styleRule('background-color')(value)).toBe(false);
  });
});
