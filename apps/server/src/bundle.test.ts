import { fileURLToPath } from 'node:url';
import { build, type Rolldown } from 'vite';
import { expect, test } from 'vitest';

const serverRoot = fileURLToPath(new URL('..', import.meta.url));

/** Builds the server as `pnpm build` does, in memory, and returns the bundled code. */
async function buildServer(): Promise<string> {
  const result = await build({
    root: serverRoot,
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    logLevel: 'silent',
    build: { write: false },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[];
  return outputs
    .flatMap((output) => output.output)
    .map((chunk) => (chunk.type === 'chunk' ? chunk.code : ''))
    .join('\n');
}

// Render's free tier starts the server cold; the bundle carries only what the server runs.
test('the server bundle contains no ProseMirror or Tiptap code', async () => {
  const code = await buildServer();
  expect(code).not.toMatch(/prosemirror/i);
  expect(code).not.toMatch(/@tiptap/i);
  // npm packages stay external, so what is left is the server's own code (7.3 kB on
  // 2026-12-10, down from 976 kB; 22.7 kB with 4.3's access re-checks, 2026-12-14); the
  // limit leaves room to grow while still catching an editor bundle (hundreds of kB).
  expect(code.length).toBeLessThan(50_000);
});
