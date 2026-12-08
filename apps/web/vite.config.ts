import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // The router plugin must come before the React plugin. It generates
  // src/routeTree.gen.ts from src/routes; never edit that file by hand.
  plugins: [tanstackRouter({ target: 'react', autoCodeSplitting: true }), react()],
});
