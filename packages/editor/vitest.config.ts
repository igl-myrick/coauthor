import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['src/test/setup.ts'],
    // y-dexie prints this for every doc it lets go of, and several can come at once. Nothing is wrong.
    onConsoleLog: (log) => (/^(?:Y\.Doc \S+ was destroyed\s*)+$/.test(log) ? false : undefined),
  },
});
