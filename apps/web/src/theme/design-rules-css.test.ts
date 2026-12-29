import { expect, test } from 'vitest';
import plyCss from 'ply-css/dist/css/ply.min.css?raw';

// Design system rules that hold for every stylesheet, which jsdom doesn't lay out.

const sheets = import.meta.glob<string>('../**/*.css', {
  eager: true,
  query: '?raw',
  import: 'default',
});
const scripts = import.meta.glob<string>(['../**/*.tsx', '!../**/*.test.tsx'], {
  eager: true,
  query: '?raw',
  import: 'default',
});
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('every theme property used is one that exists', () => {
  const defined = new Set(
    [plyCss, ...Object.values(sheets), ...Object.values(scripts)].flatMap((source) =>
      [...source.matchAll(/(--[\w-]+)['"]?\s*:/g)].map((match) => match[1]),
    ),
  );
  const missing = Object.entries(sheets).flatMap(([file, css]) =>
    // One with a fallback may be missing.
    [...withoutComments(css).matchAll(/var\(\s*(--(?:co|ply)-[\w-]+)\s*\)/g)]
      .filter((match) => !defined.has(match[1]))
      .map((match) => `${file}: ${match[1] ?? ''}`),
  );
  expect(missing).toEqual([]);
});

test('only what the design system names animates (§3.9)', () => {
  const animated = Object.entries(sheets)
    .filter(([, css]) => /(?:transition|animation):\s*(?!none)/.test(withoutComments(css)))
    .map(([file]) => file.replace(/^.*\//, ''));
  expect(animated.sort()).toEqual([
    'ContentEditor.css', // the read-only caret's blink
    'DocumentStatus.css', // the syncing icon
    'Menu.css',
    'Rail.css',
    'SyncStatusLine.css', // the syncing icon
    'ThreadCard.css',
    'ToolbarPopover.css',
  ]);
});

test('every "⋯" button is at least 44 px each way, at every size (§3.6)', () => {
  const rules = Object.values(sheets).flatMap((css) =>
    // Top-level rules only: one inside a media query holds for some sizes.
    [...withoutComments(css).matchAll(/^([^\s@}][^{]*)\{([^}]*)\}/gm)],
  );
  for (const button of [
    'comment-item-menu',
    'document-menu-button::after',
    'item-row-menu .btn-icon::after',
    'share-dialog-invite-more',
    'share-dialog-link-more',
    'share-dialog-person-more',
  ]) {
    const sizes = rules
      .filter(([, selector = '']) => selector.includes(button) && !selector.includes('data-layout'))
      .map(([, , body]) => body)
      .join('');
    expect(sizes, button).toMatch(/(?:min-)?width:\s*44px/);
    expect(sizes, button).toMatch(/(?:min-)?height:\s*44px/);
  }
});
