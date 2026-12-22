import { PRESET_COLORS, PRESET_LIGHT_HEX } from '@coauthor/editor';
import { expect, test } from 'vitest';
import themeCss from '../theme/theme.css?raw';

// Export writes presets in their light values (design system §3.8); they must be the theme's.

function lightColorTokens(): string {
  const blocks = themeCss
    .replace(/\r\n/g, '\n')
    .split("\n\n[data-theme='coauthor-light'] {")
    .slice(1);
  const block = blocks.find((body) => body.includes('--co-text-red:'));
  if (block === undefined) throw new Error('no light block with color tokens');
  return block.slice(0, block.indexOf('}'));
}

test.each(PRESET_COLORS)('%s matches the light theme', (name) => {
  const tokens = lightColorTokens();
  const value = (token: string) => new RegExp(`--${token}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim();
  expect(PRESET_LIGHT_HEX.text[name]).toBe(value(`co-text-${name}`));
  expect(PRESET_LIGHT_HEX.highlight[name]).toBe(value(`co-highlight-${name}`));
});
