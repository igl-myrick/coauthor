import { getSchema, type AnyExtension } from '@tiptap/core';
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
