import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname + '/fixtures',
  server: {
    port: 4173,
    strictPort: true,
  },
});
