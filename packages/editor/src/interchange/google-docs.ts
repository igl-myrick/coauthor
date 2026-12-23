// Google Docs' "Download → Web page" (import/export design, `importHtml` steps 3–5): its
// formatting lives in class rules, its nested lists are flat, and its links go through a
// redirect. This pass turns those into what the content schema already parses, on the inert
// parsed page. It runs on every import that isn't coauthor's own export, and changes nothing in
// HTML that has none of Google's shapes.

type Declarations = Map<string, string>;

/** A class's declarations, each with the position of its rule in the sheets (later wins). */
type ClassRule = Map<string, { value: string; order: number }>;

const MONOSPACE = new Set([
  'courier new',
  'consolas',
  'roboto mono',
  'source code pro',
  'monospace',
]);

const NO_COLOR = 'h1, h2, h3, h4, h5, h6, .title, .subtitle, a';

const LIST_CLASS = /^lst-kix_(.+)-(\d+)$/;

/**
 * The rules whose selector is one class (`.c3{font-weight:700}`), as Google writes them, by
 * class. Comments, at-rules (`@media`, `@import`) with their blocks, and any other selector
 * are skipped, so a descendant or compound rule never applies to every element of its class.
 */
function classRules(page: Document): Map<string, ClassRule> {
  const rules = new Map<string, ClassRule>();
  let order = 0;
  for (const style of page.querySelectorAll('style')) {
    const css = style.textContent.replace(/\/\*[\s\S]*?\*\//g, '');
    let at = 0;
    while (at < css.length) {
      const open = css.indexOf('{', at);
      if (open === -1) break;
      const selector = css.slice(at, open).trim();
      if (selector.startsWith('@')) {
        // Skips the at-rule's whole block, nested rules included.
        let depth = 1;
        let end = open + 1;
        for (; end < css.length && depth > 0; end++) {
          if (css[end] === '{') depth++;
          else if (css[end] === '}') depth--;
        }
        at = end;
        continue;
      }
      const close = css.indexOf('}', open);
      const body = css.slice(open + 1, close === -1 ? css.length : close);
      at = close === -1 ? css.length : close + 1;
      order++;
      for (const part of selector.split(',')) {
        const name = /^\.([\w-]+)$/.exec(part.trim())?.[1];
        if (name === undefined) continue;
        const rule: ClassRule =
          rules.get(name) ?? new Map<string, { value: string; order: number }>();
        for (const declaration of body.split(';')) {
          const colon = declaration.indexOf(':');
          if (colon === -1) continue;
          const property = declaration.slice(0, colon).trim().toLowerCase();
          rule.set(property, { value: declaration.slice(colon + 1).trim(), order });
        }
        rules.set(name, rule);
      }
    }
  }
  return rules;
}

/** What an element's classes say, the later rule winning as in CSS. */
function declarationsFor(element: Element, rules: Map<string, ClassRule>): Declarations {
  const winners = new Map<string, { value: string; order: number }>();
  for (const name of element.classList) {
    for (const [property, entry] of rules.get(name) ?? []) {
      const current = winners.get(property);
      if (current === undefined || entry.order > current.order) winners.set(property, entry);
    }
  }
  return new Map([...winners].map(([property, { value }]) => [property, value]));
}

function firstFamily(value: string): string {
  return (value.split(',')[0] ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();
}

/** Whether an element around this one sets `property` inline, as this pass does. */
function setAround(element: HTMLElement, property: string): boolean {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (node.style.getPropertyValue(property) !== '') return true;
  }
  return false;
}

/** The formatting the schema keeps, as inline styles the marks parse (as on paste). */
function inlineFormatting(element: HTMLElement, declarations: Declarations): void {
  const { style } = element;
  const set = (property: string, value: string) => {
    if (style.getPropertyValue(property) === '') style.setProperty(property, value);
  };
  const weight = declarations.get('font-weight');
  if (weight !== undefined && (weight === 'bold' || Number(weight) >= 600)) {
    set('font-weight', '700');
  } else if (weight !== undefined && setAround(element, 'font-weight')) {
    // Plain text in a bold list item, say.
    set('font-weight', '400');
  }
  const slant = declarations.get('font-style');
  if (slant === 'italic') set('font-style', 'italic');
  else if (slant === 'normal' && setAround(element, 'font-style')) set('font-style', 'normal');
  const decoration = `${declarations.get('text-decoration') ?? ''} ${declarations.get('text-decoration-line') ?? ''}`;
  // A link's underline is how links look, not formatting.
  const link = element.closest('a') !== null || element.querySelector('a') !== null;
  const lines = ['underline', 'line-through'].filter(
    (line) => decoration.includes(line) && !(link && line === 'underline'),
  );
  if (lines.length > 0) set('text-decoration', lines.join(' '));
  const color = declarations.get('color');
  // Headings' colors are Google's style defaults; links' are how links look.
  if (color !== undefined && !link && element.closest(NO_COLOR) === null) set('color', color);
  const background = declarations.get('background-color');
  if (background !== undefined) set('background-color', background);
}

function wrapInCode(element: Element): void {
  const code = element.ownerDocument.createElement('code');
  code.append(...element.childNodes);
  element.append(code);
}

function applyClassRules(page: Document): void {
  const rules = classRules(page);
  if (rules.size === 0) return;
  for (const element of page.body.querySelectorAll<HTMLElement>('[class]')) {
    const declarations = declarationsFor(element, rules);
    if (declarations.size === 0) continue;
    inlineFormatting(element, declarations);
    const family = declarations.get('font-family');
    if (family !== undefined && MONOSPACE.has(firstFamily(family))) wrapInCode(element);
  }
}

function listLevel(list: Element): { id: string; level: number } | null {
  for (const name of list.classList) {
    const match = LIST_CLASS.exec(name);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      return { id: match[1], level: Number(match[2]) };
    }
  }
  return null;
}

function isGoogleList(node: Element | null): node is HTMLElement {
  return (
    node !== null && (node.tagName === 'UL' || node.tagName === 'OL') && listLevel(node) !== null
  );
}

/** Consecutive flat lists of one Google list become one nested list (design, step 4). */
function rebuildLists(page: Document): void {
  const visited = new Set<Element>();
  for (const first of [...page.body.querySelectorAll('ul, ol')]) {
    if (visited.has(first) || !isGoogleList(first)) continue;
    const run: HTMLElement[] = [];
    for (let node: Element | null = first; isGoogleList(node); node = node.nextElementSibling) {
      run.push(node);
      visited.add(node);
    }
    // stack[n]: the list at level n of the list being built.
    let stack: HTMLElement[] = [];
    let id: string | null = null;
    for (const flat of run) {
      const where = listLevel(flat);
      if (where === null) continue;
      if (where.id !== id) {
        stack = [];
        id = where.id;
      }
      const level = Math.min(where.level, stack.length);
      let target = stack[level];
      if (target === undefined || target.tagName !== flat.tagName) {
        target = page.createElement(flat.tagName.toLowerCase());
        // Google numbers a list that continues after other blocks with `start`.
        const start = flat.getAttribute('start');
        if (flat.tagName === 'OL' && start !== null) target.setAttribute('start', start);
        const parent = level === 0 ? null : stack[level - 1]?.lastElementChild;
        if (parent) parent.append(target);
        else flat.before(target);
      }
      stack = [...stack.slice(0, level), target];
      target.append(...flat.children);
      flat.remove();
    }
  }
}

/** A list with checked items: Google strikes them through on the item itself (design, step 4). */
function findLostChecklists(page: Document, rules: Map<string, ClassRule>): boolean {
  return [...page.body.querySelectorAll('li[class]')].some((item) => {
    const decoration = declarationsFor(item, rules);
    return `${decoration.get('text-decoration') ?? ''} ${decoration.get('text-decoration-line') ?? ''}`.includes(
      'line-through',
    );
  });
}

/** `https://www.google.com/url?q=<target>&…` → `<target>` (design, step 5). */
function unwrapRedirects(page: Document): void {
  for (const link of page.body.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href') ?? '';
    if (!href.startsWith('https://www.google.com/url?')) continue;
    const target = new URLSearchParams(href.slice(href.indexOf('?') + 1)).get('q');
    if (target !== null) link.setAttribute('href', target);
  }
}

/**
 * Takes out comments: their markers in the text, and what they say, which Google writes in a box
 * for each at the end. Left in, everyone the document is shared with could read them.
 */
function removeComments(page: Document): boolean {
  let found = false;
  for (const link of page.body.querySelectorAll('a[id^="cmnt"]')) {
    if (/^cmnt_ref\d+$/.test(link.id)) {
      (link.closest('sup') ?? link).remove();
    } else if (/^cmnt\d+$/.test(link.id)) {
      const paragraph = link.closest('p');
      const box = link.closest('div');
      // The whole box only when the comment starts it: another div may hold the document too.
      if (box !== null && box.firstElementChild === paragraph) box.remove();
      else (paragraph ?? link).remove();
    } else continue;
    found = true;
  }
  return found;
}

/** A footnote's number and text stay, without the links between them, which lead nowhere here. */
function unlinkFootnotes(page: Document): void {
  for (const link of page.body.querySelectorAll('a[id^="ftnt"]')) {
    if (/^ftnt(_ref)?\d+$/.test(link.id)) link.replaceWith(...link.childNodes);
  }
}

/** A page break is a hidden rule inside a paragraph, which parsing splits, leaving an empty one. */
function removePageBreaks(page: Document): void {
  for (const rule of page.body.querySelectorAll('hr[style*="page-break-before"]')) {
    const rest = rule.nextElementSibling;
    if (rest?.tagName === 'P' && rest.attributes.length === 0 && rest.childNodes.length === 0) {
      rest.remove();
    }
    rule.remove();
  }
}

/**
 * Rewrites Google Docs' shapes on the parsed page. Reports whether a checklist was found, which
 * comes in as bullets (Google's export doesn't say which items are checklist items), and whether
 * comments were, which are left out.
 */
export function cleanGoogleDocs(page: Document): {
  checklistLost: boolean;
  commentsLost: boolean;
} {
  const commentsLost = removeComments(page);
  unlinkFootnotes(page);
  removePageBreaks(page);
  const checklistLost = findLostChecklists(page, classRules(page));
  applyClassRules(page);
  rebuildLists(page);
  unwrapRedirects(page);
  return { checklistLost, commentsLost };
}
