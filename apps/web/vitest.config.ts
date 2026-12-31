import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { configDefaults, defineConfig } from 'vitest/config';

// Tests use the committed src/routeTree.gen.ts as is, so the router plugin
// (which would regenerate it) is left out here.
export default defineConfig({
  plugins: [react()],
  test: {
    // y-dexie prints this for every doc it lets go of, and several can come at once. Nothing is wrong.
    onConsoleLog: (log) => (/^(?:Y\.Doc \S+ was destroyed\s*)+$/.test(log) ? false : undefined),
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'jsdom',
          setupFiles: ['./src/test/setup.ts'],
          exclude: [...configDefaults.exclude, '**/*.live.test.ts'],
          // Vitest blanks CSS by default; the theme tests read CSS as text (?raw).
          css: { include: [/\.css\?raw$/] },
        },
      },
      {
        // Against an in-process collab server and local Supabase, with the server's own
        // test setup (local Supabase up, `collab_server` able to log in) and test kit.
        extends: true,
        test: {
          name: 'live',
          environment: 'node',
          include: ['src/**/*.live.test.ts'],
          globalSetup: [fileURLToPath(import.meta.resolve('@coauthor/server/global-setup'))],
          setupFiles: ['fake-indexeddb/auto'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
