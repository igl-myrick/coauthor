// Google Docs' "Download → Web page" (import/export design, `importHtml` steps 3–5): its
// formatting lives in class rules, its nested lists are flat, and its links go through a
// redirect. This pass turns those into what the content schema already parses, on the inert
// parsed page. It runs on every import that isn't coauthor's own export, and changes nothing in
// HTML that has none of Google's shapes.

type Declarations = Map<string, string>;

const MONOSPACE = new Set([
  'courier new',
  'consolas',
  'roboto mono',
  'source code pro',
  'monospace',
]);

const NO_COLOR = 'h1, h2, h3, h4, h5, h6, .title, .subtitle, a';

const LIST_CLASS = /^lst-kix_(.+)-(\d+)$/;

/** Single-class rules (`.c3{font-weight:700}`), in sheet order; other selectors are skipped. */
function classRules(page: Document): Map<string, Declarations> {
  const rules = new Map<string, Declarations>();
  for (const style of page.querySelectorAll('style')) {
    for (const [, name = '', body = ''] of style.textContent.matchAll(
      /\.([\w-]+)\s*\{([^}]*)\}/g,
    )) {
      const declarations = rules.get(name) ?? new Map<string, string>();
      for (const declaration of body.split(';')) {
        const colon = declaration.indexOf(':');
        if (colon === -1) continue;
        const property = declaration.slice(0, colon).trim().toLowerCase();
        declarations.set(property, declaration.slice(colon + 1).trim());
      }
      rules.set(name, declarations);
    }
  }
  return rules;
}

/** What an element's classes say, later rules winning as in CSS. */
function declarationsFor(element: Element, rules: Map<string, Declarations>): Declarations {
  const result: Declarations = new Map();
  for (const [name, declarations] of rules) {
    if (!element.classList.contains(name)) continue;
    for (const [property, value] of declarations) result.set(property, value);
  }
  return result;
}

function firstFamily(value: string): string {
  return (value.split(',')[0] ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();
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
  }
  if (declarations.get('font-style') === 'italic') set('font-style', 'italic');
  const decoration = `${declarations.get('text-decoration') ?? ''} ${declarations.get('text-decoration-line') ?? ''}`;
  const lines = ['underline', 'line-through'].filter((line) => decoration.includes(line));
  // A link's underline is how links look, not formatting.
  const link = element.closest('a') !== null || element.querySelector('a') !== null;
  if (link) lines.splice(lines.indexOf('underline') >>> 0, lines.includes('underline') ? 1 : 0);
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
function findLostChecklists(page: Document, rules: Map<string, Declarations>): boolean {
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
 * Rewrites Google Docs' shapes on the parsed page. Reports whether a checklist was found, which
 * comes in as bullets: Google's export doesn't say which items are checklist items.
 */
export function cleanGoogleDocs(page: Document): { checklistLost: boolean } {
  const checklistLost = findLostChecklists(page, classRules(page));
  applyClassRules(page);
  rebuildLists(page);
  unwrapRedirects(page);
  return { checklistLost };
}
