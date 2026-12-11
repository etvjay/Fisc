import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

/* One file out. The console beside it is still dependency-free: this bundle is loaded by a script tag
 * and mounts into slots the console leaves empty. If the build is absent the console renders exactly
 * as it did before, read-only, with no wallet.
 */
export default defineConfig({
  plugins: [react()],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: fileURLToPath(new URL('../dist/', import.meta.url)),
    emptyOutDir: false,
    cssCodeSplit: false,
    minify: 'esbuild',
    target: 'es2020',
    lib: {
      entry: fileURLToPath(new URL('./src/main.jsx', import.meta.url)),
      name: 'FiscWallet',
      formats: ['iife'],
      fileName: () => 'wallet.js',
    },
    rollupOptions: { output: { assetFileNames: 'wallet.[ext]' } },
  },
  server: { root: here, port: 5174 },
});
