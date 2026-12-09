import { defineConfig } from 'vite';

// Builds the server for Node: `dist/main.js`, with the workspace packages (`@coauthor/*`,
// TypeScript sources) bundled in and every npm package left as an import.
export default defineConfig({
  build: {
    ssr: 'src/main.ts',
    outDir: 'dist',
    target: 'node24',
    emptyOutDir: true,
  },
  ssr: {
    noExternal: [/^@coauthor\//],
  },
});
