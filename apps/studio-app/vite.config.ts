import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { ddt2000LocalPlugin } from './ddt_vite_plugin';

export default defineConfig({
  plugins: [react(), ddt2000LocalPlugin()],
  resolve: {
    alias: {
      '@renault-studio/core-uds': path.resolve(__dirname, '../../packages/core-uds/index.ts'),
    },
  },
  server: {
    port: 5173,
    host: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
