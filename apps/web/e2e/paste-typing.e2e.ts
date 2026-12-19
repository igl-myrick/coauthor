// Pasting over a long document where much of the text stays (4.10e): the binding keeps those
// letters and they are typed again, which must cost about what pasting new text does.
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createDocument, editorOf, signIn } from './app';
import { readUsers } from './users';

test.setTimeout(120_000);

test('select all and paste over a 20-page essay stays about as fast as pasting new text', async ({
  page,
}) => {
  const { ana } = readUsers();
  const title = `Paste ${randomBytes(3).toString('hex')}`;
  await signIn(page, ana);
  await createDocument(page, title);
  await editorOf(page, title).click();

  const results = await page.evaluate(async () => {
    type PageEditor = {
      commands: { setContent: (html: string) => void; selectAll: () => void; focus: () => void };
      getText: () => string;
    };
    const element = document.querySelector<HTMLElement & { editor?: PageEditor }>('.ProseMirror');
    const editor = element?.editor;
    if (element === null || editor === undefined) throw new Error('no editor');

    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const words =
      'the of essay argument evidence history people source chapter reading claim shows that within because however century analysis later'.split(
        ' ',
      );
    const paragraph = () => {
      let text = '';
      while (text.length < 2000) text += `${words[Math.floor(random() * words.length)]} `;
      return text.trim();
    };
    const essay = Array.from({ length: 40 }, paragraph);
    const html = (paragraphs: string[]) => paragraphs.map((p) => `<p>${p}</p>`).join('');
    const revised = essay.map((p) => `${p.slice(0, 1000)}REVISED${p.slice(1007)}`);
    const different = Array.from({ length: 40 }, () => paragraph().toUpperCase());
    const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

    const paste = async (paragraphs: string[]) => {
      editor.commands.setContent(html(essay));
      await settle();
      editor.commands.focus();
      editor.commands.selectAll();
      const data = new DataTransfer();
      data.setData('text/html', html(paragraphs));
      data.setData('text/plain', paragraphs.join('\n\n'));
      const start = performance.now();
      element.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
      // The recorder runs in the view update after the paste; wait for the next task.
      await new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(null);
      });
      const work = performance.now() - start;
      const ok = editor.getText().replace(/\s+/g, '') === paragraphs.join('').replace(/\s+/g, '');
      await settle();
      return { work, ok };
    };

    const runs = { different: [] as number[], revised: [] as number[], identical: [] as number[] };
    let allOk = true;
    for (let round = 0; round < 5; round++) {
      for (const [name, paragraphs] of [
        ['different', different],
        ['revised', revised],
        ['identical', essay],
      ] as const) {
        const { work, ok } = await paste(paragraphs);
        runs[name].push(work);
        allOk &&= ok;
      }
    }
    const median = (values: number[]) => [...values].sort((a, b) => a - b)[2] ?? Infinity;
    return {
      chars: html(essay).length,
      allOk,
      different: median(runs.different),
      revised: median(runs.revised),
      identical: median(runs.identical),
    };
  });

  console.log(
    `paste medians: different ${Math.round(results.different)} ms, revised ${Math.round(results.revised)} ms, identical ${Math.round(results.identical)} ms`,
  );
  expect(results.chars).toBeGreaterThan(75_000);
  expect(results.allOk).toBe(true);
  const limit = 2 * results.different + 16;
  expect(results.revised).toBeLessThanOrEqual(limit);
  expect(results.identical).toBeLessThanOrEqual(limit);
});
