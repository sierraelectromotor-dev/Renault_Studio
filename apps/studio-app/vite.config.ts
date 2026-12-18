import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { ddt2000LocalPlugin } from './ddt_vite_plugin';
import { wifiObdLocalPlugin } from './wifi_obd_vite_plugin';

export default defineConfig({
  plugins: [react(), ddt2000LocalPlugin(), wifiObdLocalPlugin()],
  resolve: {
    alias: {
      '@renault-studio/core-uds': path.resolve(__dirname, '../../packages/core-uds/index.ts'),
    },
  },
  server: {
    port: 5173,
    host: true,
    watch: {
      ignored: ['**/android/**'],
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
