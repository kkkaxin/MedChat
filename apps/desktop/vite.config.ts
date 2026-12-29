import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: `${rootDir}src/renderer`,
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: `${rootDir}dist/renderer`,
    emptyOutDir: true,
    chunkSizeWarningLimit: 1600,
  },
  server: {
    port: 5199,
    strictPort: true,
  },
});
