import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- import alias, not an identifier
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  optimizeDeps: {
    exclude: [
      '@editorjs/ui',
      '@editorjs/core',
    ],
  },
  build: {
    rolldownOptions: {
      external: [
        '@editorjs/ui',
        '@editorjs/core',
      ],
    },
  },
});
