import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Tests use the committed src/routeTree.gen.ts as is, so the router plugin
// (which would regenerate it) is left out here.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Vitest blanks CSS by default; the theme tests read CSS as text (?raw).
    css: { include: [/\.css\?raw$/] },
  },
});
