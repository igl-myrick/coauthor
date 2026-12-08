// Email and password sign-in is for local development and tests only, and must be absent
// from production builds (slice plan 1.8). This builds the app the way `vite build` does
// for production and searches every emitted file for the email form. A development build
// is searched too, so the markers are known to find the form when it is there.

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { afterAll, describe, expect, test } from 'vitest';

const APP_ROOT = join(import.meta.dirname, '..', '..');
const MARKERS = ['data-dev-email-sign-in', 'Local development only', 'Sign in with email'];
const outDirs: string[] = [];

async function builtText(nodeEnv: 'production' | 'development'): Promise<string> {
  const outDir = await mkdtemp(join(tmpdir(), 'coauthor-web-build-'));
  outDirs.push(outDir);
  // `import.meta.env.DEV` follows NODE_ENV, which Vitest sets to `test`.
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = nodeEnv;
  try {
    await build({
      root: APP_ROOT,
      configFile: join(APP_ROOT, 'vite.config.ts'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  } finally {
    process.env.NODE_ENV = previous;
  }
  const files = await readdir(outDir, { recursive: true, withFileTypes: true });
  const texts = await Promise.all(
    files
      .filter((file) => file.isFile() && /\.(js|html|css)$/.test(file.name))
      .map((file) => readFile(join(file.parentPath, file.name), 'utf8')),
  );
  return texts.join('\n');
}

afterAll(async () => {
  await Promise.all(outDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('email sign-in in builds', () => {
  test('a development build contains it (the markers work)', async () => {
    const text = await builtText('development');
    for (const marker of MARKERS) expect(text).toContain(marker);
  }, 60_000);

  test('a production build does not', async () => {
    const text = await builtText('production');
    // The sign-in page itself is there (JSX splits "Continue with {label}").
    expect(text).toContain('Sign in to open your documents.');
    for (const marker of MARKERS) expect(text).not.toContain(marker);
  }, 60_000);
});
