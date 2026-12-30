// Steps a person takes in the app, found by role and accessible name.
import { randomBytes } from 'node:crypto';
import { createConfirmedUser, localProject } from '@coauthor/server/local-stack';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type ViewportSize,
  type WebSocketRoute,
} from '@playwright/test';
import { E2E_COLLAB_PORT } from './ports';
import type { TestUser } from './users';

/**
 * A user of this test's own. The other tests' users collect documents, and Playwright's WebKit on
 * Windows takes about 15 ms to save or read each one, so a first sync could take over 10 seconds.
 */
export async function newUser(displayName = 'E2E user'): Promise<TestUser> {
  const user = {
    email: `e2e-${randomBytes(6).toString('hex')}@example.com`,
    password: randomBytes(18).toString('base64url'),
    displayName,
  };
  await createConfirmedUser(localProject(), user);
  return user;
}

/** Signs in through the local-only email form and waits for the document list. */
export async function signIn(page: Page, user: TestUser): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in with email' }).click();
  // Usually 2 s, but 4 s and more in Firefox with other tests running: the development build
  // loads the list's files one by one.
  await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible({
    timeout: 20_000,
  });
}

/** Presses Sign out in the account menu. It may ask before it does. */
export async function signOut(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: /Account$/ })
    .click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
}

/** Creates a document from the list and gives it a title, saved at once (leaving the field saves). */
export async function createDocument(page: Page, title: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: 'New document' })
    .click();
  const field = page.getByRole('textbox', { name: 'Title', exact: true });
  await field.fill(title);
  await field.press('Tab');
}

// One metadata sync: the worker pulls on start, on focus and every 30 seconds.
const ONE_SYNC = 45_000;

/**
 * For a change saved on this device to show. It takes a moment, but on a busy computer a click
 * alone took 3 seconds in WebKit, and what it changes over 5.
 */
export const SAVED_HERE = 15_000;

/**
 * Adds someone to the open document in the share dialog, and waits until the server has it. The
 * dialog stays open. Their row is waited for first: until it shows, nothing says "Waiting to
 * sync", which would pass for synced, and the dialog is still changing size, so a click in it can
 * miss.
 */
export async function addToDocument(
  page: Page,
  title: string,
  person: TestUser,
  role: 'viewer' | 'commenter' | 'editor',
): Promise<Locator> {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Share "${title}"` });
  await dialog.getByRole('searchbox', { name: 'Add people' }).fill(person.email);
  await dialog
    .getByRole('list', { name: 'Search results' })
    .getByRole('button', { name: `Add ${person.displayName}` })
    .click();
  await page.getByRole('menuitem', { name: `Add as ${role}` }).click();
  const row = dialog
    .getByRole('list', { name: 'People with access' })
    .getByRole('listitem')
    .filter({ hasText: person.displayName });
  await expect(row).toBeVisible({ timeout: SAVED_HERE });
  await expect(row.getByText('Waiting to sync')).toHaveCount(0, { timeout: ONE_SYNC });
  return dialog;
}

/** Closes the share dialog, and checks it has: left open, it would block every later click. */
export async function closeShareDialog(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
}

/** Shares the open document with someone, waits until the server has it, and closes the dialog. */
export async function shareWith(...share: Parameters<typeof addToDocument>): Promise<void> {
  await closeShareDialog(await addToDocument(...share));
}

/** The document's page: the editor, named by the document's title. */
export function editorOf(page: Page, title: string) {
  return page.getByRole('textbox', { name: title, exact: true });
}

/** The open document's status line. */
export const documentStatus = (page: Page) => page.locator('.document-status');

/** The rail's status line. */
export const railStatus = (page: Page) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('status');

/** Opens a document from All documents, once this device has it. */
export async function openFromList(page: Page, title: string): Promise<void> {
  await page
    .getByRole('list', { name: 'All documents' })
    .getByRole('link', { name: title, exact: true })
    .click({ timeout: ONE_SYNC });
}

/** Goes from a document back to All documents, which closes it. */
export async function goToList(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'All documents', exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
}

/** Opens a list from the rail. */
export async function openList(page: Page, name: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name, exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

/** A document's link in the list that is open. */
export const rowLink = (page: Page, title: string) =>
  page.getByRole('main').getByRole('link', { name: title, exact: true });

/** Chooses an action from the menu of a document's row. */
export async function chooseAction(page: Page, title: string, entry: string): Promise<void> {
  await page.getByRole('button', { name: `More actions for "${title}"` }).click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}

/** Chooses an action that asks first, confirms it, and waits for the row to go. */
export async function confirmAction(page: Page, title: string, entry: string): Promise<void> {
  await chooseAction(page, title, entry);
  await page.getByRole('alertdialog').getByRole('button', { name: entry, exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: SAVED_HERE });
  await expect(rowLink(page, title)).toHaveCount(0, { timeout: SAVED_HERE });
}

/** Adds a line at the end of the document. */
export async function addLine(page: Page, editor: Locator, line: string): Promise<void> {
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(line);
  await expect(editor).toContainText(line);
}

/**
 * Where a document's text is saved, as this browser knows: on the server too once the server has
 * answered that it has it. `text` must have been put in at once.
 */
export function whereSaved(
  page: Page,
  text: string,
): Promise<'nowhere' | 'on this device' | 'on the server'> {
  return page.evaluate(async (wanted) => {
    const result = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(request.error ?? new Error('reading the database failed'));
        };
      });
    const db = await result(indexedDB.open('coauthor'));
    try {
      // y-dexie's table of saved changes, and the last one of each document that the server has:
      // `UPDATES_TABLE` and `ContentUploadRow` in packages/editor/src/persistence.ts.
      const tx = db.transaction(['$contents.doc_updates', 'contentUploads']);
      const [rows, uploads] = (await Promise.all([
        result(tx.objectStore('$contents.doc_updates').getAll()),
        result(tx.objectStore('contentUploads').getAll()),
      ])) as [{ i: number; k: string; u: Uint8Array }[], { key: string; through: number }[]];
      const row = rows.find(({ u }) => new TextDecoder('latin1').decode(u).includes(wanted));
      if (row === undefined) return 'nowhere';
      const through = uploads.find(({ key }) => key === row.k)?.through ?? 0;
      return row.i <= through ? 'on the server' : 'on this device';
    } finally {
      db.close();
    }
  }, text);
}

/**
 * Waits until the server has every change to documents and sharing made in this browser. The rail
 * can't say so: it reads what waits once a second, so "All changes synced" may be from before.
 */
export async function waitUntilSent(page: Page): Promise<void> {
  const waiting = () =>
    page.evaluate(async () => {
      const result = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.onsuccess = () => {
            resolve(request.result);
          };
          request.onerror = () => {
            reject(request.error ?? new Error('reading the database failed'));
          };
        });
      const db = await result(indexedDB.open('coauthor'));
      try {
        const entries = (await result(db.transaction('outbox').objectStore('outbox').getAll())) as {
          op: string;
        }[];
        // Opening a document is recorded too, and never counts as waiting: `waitingDocuments` in
        // packages/sync/src/waiting.ts.
        return entries.map(({ op }) => op).filter((op) => op !== 'userState.touch');
      } finally {
        db.close();
      }
    });
  await expect.poll(waiting, { timeout: ONE_SYNC }).toEqual([]);
}

/** Selects the first `phrase` in the page, as a drag would, and lets the editor see it. */
export async function selectText(page: Page, editor: Locator, phrase: string): Promise<void> {
  await editor.evaluate((element, wanted) => {
    // The page's text, across the nodes highlights and formatting split it into; carets'
    // labels are not text.
    const nodes: { node: Text; start: number }[] = [];
    let text = '';
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      // A read-only page is itself contenteditable="false"; only widgets inside it count.
      const widget = node.parentElement?.closest('[contenteditable="false"]');
      if (widget != null && widget !== element) continue;
      nodes.push({ node: node as Text, start: text.length });
      text += node.textContent ?? '';
    }
    const at = text.indexOf(wanted);
    if (at === -1) throw new Error(`no "${wanted}" in the page`);
    const place = (offset: number) => {
      const found = nodes.findLast(({ start }) => start <= offset);
      if (found === undefined) throw new Error('no text');
      return [found.node, offset - found.start] as const;
    };
    (element as HTMLElement).focus();
    const range = document.createRange();
    range.setStart(...place(at));
    range.setEnd(...place(at + wanted.length));
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, phrase);
  // ProseMirror reads the browser's selection a moment later; WebKit under load takes longer. The
  // Comment button alone doesn't show that: an earlier selection may have enabled it already, and
  // the next step would then act on that text.
  await expect
    .poll(
      () =>
        editor.evaluate((element) => {
          type PageEditor = {
            state: {
              selection: { from: number; to: number };
              doc: { textBetween: (from: number, to: number) => string };
            };
          };
          const { state } = (element as HTMLElement & { editor?: PageEditor }).editor ?? {};
          if (state === undefined) throw new Error('no editor');
          return state.doc.textBetween(state.selection.from, state.selection.to);
        }),
      { timeout: 15_000 },
    )
    .toBe(phrase);
  await expect(page.getByRole('button', { name: 'Comment', exact: true })).toHaveAttribute(
    'aria-disabled',
    'false',
    { timeout: 15_000 },
  );
}

/** Starts a thread on `phrase` with `body`, from the toolbar. */
export async function comment(
  page: Page,
  editor: Locator,
  phrase: string,
  body: string,
): Promise<void> {
  await selectText(page, editor, phrase);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  const field = page.getByRole('textbox', { name: 'Comment', exact: true });
  await field.fill(body);
  await field.press('Control+Enter');
  await expect(page.getByRole('article').filter({ hasText: body })).toBeVisible();
}

/** How far the document page is scrolled: the window scrolls it. */
export async function pageScroll(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}

/**
 * The highest the page is scrolled to (the smallest scroll) while `action` runs and for a moment
 * after: a jump to the top shows here even when something scrolls back down afterwards.
 */
export async function highestScrollDuring(
  page: Page,
  action: () => Promise<void>,
): Promise<number> {
  await page.evaluate(() => {
    const holder = window as unknown as { highestScroll: number };
    holder.highestScroll = window.scrollY;
    window.addEventListener('scroll', () => {
      holder.highestScroll = Math.min(holder.highestScroll, window.scrollY);
    });
  });
  await action();
  // Time for a late jump to land: when there is none, nothing on screen says so.
  await page.waitForTimeout(300);
  return page.evaluate(() => (window as unknown as { highestScroll: number }).highestScroll);
}

/**
 * Turns Show all threads on for every page `context` opens (4.10f): the preference this device
 * keeps, set before the app reads it.
 */
export async function showAllThreads(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    // Only the app's own pages: frames such as about:blank may have no storage.
    if (location.protocol !== 'http:') return;
    const key = 'coauthor:preferences';
    const stored = JSON.parse(localStorage.getItem(key) ?? '{"state":{},"version":0}') as {
      state: Record<string, unknown>;
      version: number;
    };
    localStorage.setItem(
      key,
      JSON.stringify({ ...stored, state: { ...stored.state, showAllThreads: true } }),
    );
  });
}

/**
 * Lets a test cut the context's connection to the collab server and keep it cut. `setOffline`
 * leaves an open socket up until its keep-alive gives up: 39 seconds later in Chromium, and over a
 * minute in Firefox and WebKit (measured 2026-12-23).
 */
export async function collabConnection(context: BrowserContext) {
  let cut = false;
  const open = new Set<WebSocketRoute>();
  const forbidden = new Set<string>();
  await context.routeWebSocket(new RegExp(`:${E2E_COLLAB_PORT}`), async (socket) => {
    if (cut) {
      await socket.close();
      return;
    }
    const server = socket.connectToServer();
    // Refusing a document, the server sends its name and the reason in one message.
    server.onMessage((message) => {
      const text = typeof message === 'string' ? message : message.toString('latin1');
      const id = /doc:([0-9a-f-]{36})[^]*forbidden/.exec(text)?.[1];
      if (id !== undefined) forbidden.add(id);
      socket.send(message);
    });
    open.add(socket);
  });
  return {
    cut: async () => {
      cut = true;
      for (const socket of open) await socket.close();
      open.clear();
    },
    restore: () => {
      cut = false;
    },
    /** Whether the server has refused someone here the document, as they have no access to it. */
    isForbidden: (documentId: string) => forbidden.has(documentId),
  };
}

/**
 * Lets a test take the context offline and back. `setOffline` alone isn't enough: in Firefox and
 * WebKit an open document goes on sending its changes. Call it before the context opens a page.
 */
export async function offlineSwitch(context: BrowserContext) {
  const collab = await collabConnection(context);
  return {
    /** Goes offline, and waits until the document open in `page` says so. */
    goOffline: async (page: Page) => {
      await context.setOffline(true);
      await collab.cut();
      await expect(documentStatus(page)).toHaveText('Offline · changes saved on this device');
    },
    goOnline: async () => {
      collab.restore();
      await context.setOffline(false);
    },
    isForbidden: collab.isForbidden,
  };
}

export type SharedScene = {
  contextB: BrowserContext;
  pageA: Page;
  pageB: Page;
  editorA: Locator;
  editorB: Locator;
  /** Takes Ben offline and back. */
  networkB: Awaited<ReturnType<typeof offlineSwitch>>;
};

/**
 * Ana creates a document holding `text` and shares it with Ben as an editor, and he opens it.
 * Both have it open, with everything saved, when `run` starts.
 */
export async function withSharedDocument(
  browser: Browser,
  options: {
    ana: TestUser;
    ben: TestUser;
    title: string;
    text: string;
    viewport?: ViewportSize;
    beforeSharing?: (pageA: Page) => Promise<void>;
  },
  run: (scene: SharedScene) => Promise<void>,
): Promise<void> {
  const { ana, ben, title, text, viewport, beforeSharing } = options;
  const contextOptions = viewport === undefined ? {} : { viewport };
  const contextA = await browser.newContext(contextOptions);
  const contextB = await browser.newContext(contextOptions);
  try {
    const networkB = await offlineSwitch(contextB);
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await signIn(pageA, ana);
    await createDocument(pageA, title);
    const editorA = editorOf(pageA, title);
    await editorA.click();
    await pageA.keyboard.type(text);
    await beforeSharing?.(pageA);
    await shareWith(pageA, title, ben, 'editor');
    await expect(pageA.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    await signIn(pageB, ben);
    await openFromList(pageB, title);
    const editorB = editorOf(pageB, title);
    await expect(editorB).toContainText(text, { timeout: ONE_SYNC });
    await expect(pageB.getByText('Saved', { exact: true })).toBeVisible({ timeout: ONE_SYNC });

    await run({ contextB, pageA, pageB, editorA, editorB, networkB });
  } finally {
    await contextA.close();
    await contextB.close();
  }
}
