import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import { fileURLToPath, URL } from 'node:url';

// Preload note:
//   vite-plugin-electron defaults to ESM output under package.json
//   "type": "module", which produces a .cjs-named file containing ESM
//   `import` statements — invalid in Electron's preload context. Preload is
//   built separately by `scripts/build-preload.mjs` (esbuild → pure CJS) so
//   we get deterministic output independent of plugin internals.
//   Only the main process is built by vite-plugin-electron here.
export default defineConfig({
  plugins: [
    react(),
    electron([
      {
        entry: 'electron/main.ts',
        onstart({ startup }) {
          void startup();
        },
        vite: {
          build: {
            outDir: 'dist-electron',
            emptyOutDir: false,
            rollupOptions: {
              external: ['electron'],
              output: {
                format: 'es',
                entryFileNames: '[name].js',
              },
            },
          },
        },
      },
    ]),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5273,
    strictPort: true,
  },
});
