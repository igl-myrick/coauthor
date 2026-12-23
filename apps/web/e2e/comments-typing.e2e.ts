// Typing speed with many threads (4.10c, note 2): 1,500 paragraphs and 200 threads, their
// highlights drawn and the margin showing. A regression guard, Chromium only (maintainer,
// 2026-12-17): the threads add under a frame, 16 ms, to the median keystroke.
//
// The same typing with no threads at all is measured in the same page. The time itself depends on
// the machine and on `vite dev`, whose React does much more than a release build (16 ms with no
// threads on a CI runner); what the threads add doesn't. Both are logged. The two take turns, after
// some typing that isn't counted: a page gets faster as it warms up, and other tests come and go,
// so measuring one and then the other compared two different moments.
import { randomBytes } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createDocument, editorOf, showAllThreads, signIn } from './app';
import { readUsers } from './users';

test.setTimeout(180_000);

const PARAGRAPHS = 1_500;
const THREADS = 200;
const ROUNDS = 5;
const KEYSTROKES = 40;
/** Typed before each measurement and not counted. */
const WARM_UP = 10;

type Times = { work: number[]; painted: number[] };

/**
 * Each keystroke's times from its key down: the work it causes (the editor, the comments,
 * React) until the next task runs; and until the frame after it is painted, which includes
 * waiting for that frame. The budget is for the work.
 */
async function timeTyping(page: Page, paragraph: Locator): Promise<Times> {
  await paragraph.scrollIntoViewIfNeeded();
  await paragraph.click();
  await page.keyboard.press('End');
  await page.keyboard.type('x'.repeat(WARM_UP), { delay: 50 });
  await page.evaluate(() => {
    const times: Times = { work: [], painted: [] };
    const keystrokes = (event: KeyboardEvent) => {
      const start = event.timeStamp;
      const after = new MessageChannel();
      after.port1.onmessage = () => {
        times.work.push(performance.now() - start);
      };
      after.port2.postMessage(null);
      requestAnimationFrame(() => {
        setTimeout(() => {
          times.painted.push(performance.now() - start);
        }, 0);
      });
    };
    document.addEventListener('keydown', keystrokes, true);
    Object.assign(window, {
      timesPainted: () => times.painted.length,
      stopTiming: () => {
        document.removeEventListener('keydown', keystrokes, true);
        return times;
      },
    });
  });
  await page.keyboard.type('x'.repeat(KEYSTROKES), { delay: 50 });
  // The last thing timed for each keystroke.
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { timesPainted: () => number }).timesPainted()),
    )
    .toBe(KEYSTROKES);
  const times = await page.evaluate(() =>
    (window as unknown as { stopTiming: () => Times }).stopTiming(),
  );
  expect(times.work).toHaveLength(KEYSTROKES);
  return times;
}

const at = (list: number[], share: number) =>
  list.toSorted((a, b) => a - b)[Math.floor(list.length * share)] ?? Infinity;

function describeTimes(label: string, rounds: Times[]): string {
  const work = rounds.flatMap((times) => times.work);
  const painted = rounds.flatMap((times) => times.painted);
  const ms = (value: number) => `${value.toFixed(1)} ms`;
  return (
    `${label}: work median ${ms(at(work, 0.5))}, 95th percentile ${ms(at(work, 0.95))}; ` +
    `to the next paint median ${ms(at(painted, 0.5))}, 95th percentile ${ms(at(painted, 0.95))}`
  );
}

/** Leaves the document with this many new threads, spread over it, and no others. */
async function setThreads(page: Page, count: number): Promise<void> {
  await page.evaluate(async (threads) => {
    type Range = { from: number; to: number };
    type PageEditor = {
      state: {
        doc: { descendants: (visit: (node: { isText: boolean }, pos: number) => void) => void };
      };
      extensionManager: { extensions: { name: string; options: { comments?: unknown } }[] };
    };
    const editor = document.querySelector<HTMLElement & { editor?: PageEditor }>(
      '.ProseMirror',
    )?.editor;
    if (editor === undefined) throw new Error('no editor');
    // The modules the app loaded, at the URLs they were served from, so their Yjs is the app's.
    const served = async (file: string): Promise<unknown> => {
      const url = performance
        .getEntriesByType('resource')
        .map(({ name }) => name)
        .find((name) => name.includes(`/packages/editor/src/${file}`));
      if (url === undefined) throw new Error(`${file} was not served as source`);
      return import(/* @vite-ignore */ url);
    };
    const { anchorFor } = (await served('comment-anchors.ts')) as {
      anchorFor: (state: unknown, range: Range) => unknown;
    };
    const { createThread, threadsMap } = (await served('comment-threads.ts')) as {
      threadsMap: (doc: unknown) => { clear: () => void };
      createThread: (doc: unknown, thread: Record<string, unknown>) => boolean;
    };
    const comments = editor.extensionManager.extensions.find(
      ({ name }) => name === 'commentTracking',
    )?.options.comments;
    if (comments === undefined) throw new Error('no comments doc');

    threadsMap(comments).clear();
    if (threads === 0) return;
    const starts: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.isText) starts.push(pos);
    });
    const every = Math.floor(starts.length / threads);
    for (let index = 0; index < threads; index++) {
      const from = starts[index * every];
      if (from === undefined) throw new Error('not enough paragraphs');
      createThread(comments, {
        id: crypto.randomUUID(),
        commentId: crypto.randomUUID(),
        authorId: crypto.randomUUID(),
        body: `Thread ${index}`,
        anchor: anchorFor(editor.state, { from, to: from + 9 }),
        quote: 'Paragraph',
      });
    }
  }, count);
}

test('200 threads in 1,500 paragraphs add under a frame to a keystroke', async ({ page }) => {
  const { ana } = readUsers();
  const title = `Typing ${randomBytes(3).toString('hex')}`;
  await page.setViewportSize({ width: 1600, height: 900 });
  // Every card in the margin: the most the page draws (4.10f).
  await showAllThreads(page.context());
  await signIn(page, ana);
  await createDocument(page, title);
  const editor = editorOf(page, title);
  await editor.click();

  // The content and threads are made in the page with the app's own modules: typing and
  // commenting 200 times through the interface would take minutes.
  await page.evaluate((paragraphs) => {
    const element = document.querySelector<
      HTMLElement & { editor?: { commands: { setContent: (content: string) => void } } }
    >('.ProseMirror');
    if (element?.editor === undefined) throw new Error('no editor');
    element.editor.commands.setContent(
      Array.from(
        { length: paragraphs },
        (_, index) => `<p>Paragraph ${index} has a handful of words in it to read.</p>`,
      ).join(''),
    );
  }, PARAGRAPHS);
  await expect(editor.locator('p')).toHaveCount(PARAGRAPHS);

  // A paragraph of its own each time, so that none is longer than another.
  let paragraph = PARAGRAPHS / 2;
  const timeWith = async (threads: number) => {
    await setThreads(page, threads);
    await expect(editor.locator('.comment-highlight')).toHaveCount(threads, { timeout: 30_000 });
    await expect(page.locator('.comments-margin [data-card]')).toHaveCount(threads);
    return timeTyping(page, editor.locator('p').nth(paragraph++));
  };
  await timeWith(0);
  await timeWith(THREADS);

  const without: Times[] = [];
  const withThreads: Times[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    // Each goes first in turn, so that neither gains from the page still getting faster.
    if (round % 2 === 0) without.push(await timeWith(0));
    withThreads.push(await timeWith(THREADS));
    if (round % 2 === 1) without.push(await timeWith(0));
  }

  const added = without.map(
    ({ work }, round) => at(withThreads[round]?.work ?? [], 0.5) - at(work, 0.5),
  );
  console.log(describeTimes('No threads', without));
  console.log(describeTimes(`${THREADS} threads`, withThreads));
  console.log(`Added each round: ${added.map((ms) => ms.toFixed(1)).join(', ')} ms`);
  // About 3 to 5 ms (2026-12-22); about 40 ms when every card renders again on each keystroke.
  expect(at(added, 0.5)).toBeLessThan(16);
});
