import { Editor, getSchema, type AnyExtension } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { describe, expect, it, vi } from 'vitest';
import type { ColorElement } from './color-attribute';
import { HighlightColor, parseHighlightColor, renderHighlightColor } from './highlight-color';
import { parseTextColor, renderTextColor, TextColor, TextStyleWithColor } from './text-color';

function el(
  attrs: Record<string, string>,
  style: Partial<{ color: string; backgroundColor: string }>,
): ColorElement {
  return {
    getAttribute: (name: string) => attrs[name] ?? null,
    style: { color: style.color ?? '', backgroundColor: style.backgroundColor ?? '' },
  };
}

describe('text color attribute', () => {
  it('reads a preset from its data attribute before any style', () => {
    expect(parseTextColor(el({ 'data-text-color': 'red' }, { color: 'blue' }))).toBe('preset:red');
  });
  it('keeps an unknown preset', () => {
    expect(parseTextColor(el({ 'data-text-color': 'teal' }, {}))).toBe('preset:teal');
  });
  it('normalizes a pasted inline color to hex', () => {
    expect(parseTextColor(el({}, { color: 'rgb(0, 0, 255)' }))).toBe('#0000ff');
  });
  it('ignores a malformed data attribute and unusable styles', () => {
    expect(parseTextColor(el({ 'data-text-color': 'Red!' }, {}))).toBeNull();
    expect(parseTextColor(el({}, { color: 'inherit' }))).toBeNull();
  });
  it('renders presets as data attributes and custom colors as styles', () => {
    expect(renderTextColor('preset:red')).toEqual({ 'data-text-color': 'red' });
    expect(renderTextColor('preset:teal')).toEqual({ 'data-text-color': 'teal' });
    expect(renderTextColor('#0000ff')).toEqual({ style: 'color: #0000ff' });
    expect(renderTextColor('javascript:alert(1)')).toEqual({});
    expect(renderTextColor(null)).toEqual({});
  });
  it('parses a preset span that has no style attribute', () => {
    const schema = getSchema([StarterKit, TextStyleWithColor, TextColor]);
    const tags = schema.marks.textStyle?.spec.parseDOM?.map((rule) => 'tag' in rule && rule.tag);
    expect(tags).toContain('span[data-text-color]');
  });
  it('drops pasted black, in any form', () => {
    for (const color of ['#000000', '#000', 'rgb(0, 0, 0)', 'black', 'rgba(0,0,0,1)']) {
      expect(parseTextColor(el({}, { color }))).toBeNull();
    }
  });
  it('keeps near-black and a preset over a black style', () => {
    expect(parseTextColor(el({}, { color: '#0d0d0d' }))).toBe('#0d0d0d');
    expect(parseTextColor(el({ 'data-text-color': 'gray' }, { color: '#000000' }))).toBe(
      'preset:gray',
    );
  });
  it('does not drop black highlights', () => {
    expect(parseHighlightColor(el({}, { backgroundColor: '#000000' }))).toBe('#000000');
  });
});

describe('unsetTextColor', () => {
  it('removes the color and the empty textStyle mark', () => {
    const editor = new Editor({
      extensions: [StarterKit, TextStyleWithColor, TextColor],
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'red',
                marks: [{ type: 'textStyle', attrs: { color: 'preset:red' } }],
              },
            ],
          },
        ],
      },
    });
    editor.commands.selectAll();
    expect(editor.commands.unsetTextColor()).toBe(true);
    expect(editor.getJSON().content?.[0]?.content?.[0]?.marks).toBeUndefined();
    editor.destroy();
  });
});

describe('highlight color attribute', () => {
  it('does the same with background-color', () => {
    expect(parseHighlightColor(el({ 'data-highlight-color': 'yellow' }, {}))).toBe('preset:yellow');
    expect(parseHighlightColor(el({}, { backgroundColor: '#FF0' }))).toBe('#ffff00');
    expect(parseHighlightColor(el({}, {}))).toBeNull();
    expect(renderHighlightColor('preset:yellow')).toEqual({ 'data-highlight-color': 'yellow' });
    expect(renderHighlightColor('#ffff00')).toEqual({ style: 'background-color: #ffff00' });
    expect(renderHighlightColor('red')).toEqual({});
  });
});

/** Builds one command from an extension's `addCommands`, bound to a stub editor context. */
function commandFrom(extension: AnyExtension, name: string, setMark: (...a: unknown[]) => boolean) {
  const addCommands = extension.config.addCommands as
    | ((this: unknown) => Record<string, (...args: unknown[]) => (props: unknown) => boolean>)
    | undefined;
  const commands = addCommands?.call({
    name: extension.name,
    options: extension.options as unknown,
  });
  const command = commands?.[name];
  if (command === undefined) throw new Error(`no command ${name}`);
  return (value: string) => command(value)({ commands: { setMark } });
}

describe.each([
  [TextColor, 'setTextColor', 'textStyle'],
  [HighlightColor, 'setHighlightColor', 'highlight'],
] as const)('%o command %s', (extension, commandName, markName) => {
  it.each(['red', '#12345', 'preset:Red', '#00FF00'])('refuses %s and stores nothing', (value) => {
    const setMark = vi.fn(() => true);
    expect(commandFrom(extension, commandName, setMark)(value)).toBe(false);
    expect(setMark).not.toHaveBeenCalled();
  });
  it('stores a valid color', () => {
    const setMark = vi.fn(() => true);
    expect(commandFrom(extension, commandName, setMark)('preset:red')).toBe(true);
    expect(setMark).toHaveBeenCalledWith(markName, { color: 'preset:red' });
  });
});

describe('base highlight commands', () => {
  function baseCommand(
    name: 'setHighlight' | 'toggleHighlight',
    calls: { setMark: unknown[]; toggleMark: unknown[] },
  ) {
    const addCommands = HighlightColor.config.addCommands as unknown as (
      this: unknown,
    ) => Record<string, (attributes?: { color: string }) => (props: unknown) => boolean>;
    const parent = () => ({
      setHighlight:
        (attributes?: unknown) =>
        (props: { commands: { setMark: (n: string, a: unknown) => boolean } }) =>
          props.commands.setMark('highlight', attributes),
      toggleHighlight:
        (attributes?: unknown) =>
        (props: { commands: { toggleMark: (n: string, a: unknown) => boolean } }) =>
          props.commands.toggleMark('highlight', attributes),
    });
    const commands = addCommands.call({ name: 'highlight', options: {}, parent });
    const command = commands[name];
    if (command === undefined) throw new Error(name);
    return (attributes?: { color: string }) =>
      command(attributes)({
        commands: {
          setMark: (...a: unknown[]) => (calls.setMark.push(a), true),
          toggleMark: (...a: unknown[]) => (calls.toggleMark.push(a), true),
        },
      });
  }
  it.each(['setHighlight', 'toggleHighlight'] as const)('%s refuses an invalid color', (name) => {
    const calls = { setMark: [] as unknown[], toggleMark: [] as unknown[] };
    expect(baseCommand(name, calls)({ color: 'red' })).toBe(false);
    expect(baseCommand(name, calls)({ color: '#FF0000' })).toBe(false);
    expect(calls).toEqual({ setMark: [], toggleMark: [] });
  });
  it.each(['setHighlight', 'toggleHighlight'] as const)(
    '%s accepts a stored color or none',
    (name) => {
      const calls = { setMark: [] as unknown[], toggleMark: [] as unknown[] };
      expect(baseCommand(name, calls)({ color: 'preset:yellow' })).toBe(true);
      expect(baseCommand(name, calls)()).toBe(true);
      expect([...calls.setMark, ...calls.toggleMark]).toHaveLength(2);
    },
  );
});

describe('parsed colors are always stored colors', () => {
  it('drops a pasted style that converts to junk', () => {
    expect(parseTextColor(el({}, { color: 'lab(50 1e999 0)' }))).toBeNull();
    expect(parseHighlightColor(el({}, { backgroundColor: 'constructor' }))).toBeNull();
  });
});
