import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const isPwa = mode === 'pwa';
  const isExt = mode === 'extension';
  const outDir = isPwa ? 'dist-pwa' : isExt ? 'dist-extension' : 'dist';

  return {
    plugins: [react(), tailwindcss()],
    base: isPwa ? '/' : './',
    resolve: {
      alias: {
        '@dueflow/core': resolve(__dirname, '../core/src/index.ts'),
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
    },
    server: {
      port: 5173,
      strictPort: true,
    },
  };
});
