import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const WORLD_SERVER_ORIGIN = process.env.WORLD_SERVER_ORIGIN ?? 'http://127.0.0.1:4100';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: WORLD_SERVER_ORIGIN,
        changeOrigin: true,
      },
      '/mcp': {
        target: WORLD_SERVER_ORIGIN,
        changeOrigin: true,
      },
      '/healthz': {
        target: WORLD_SERVER_ORIGIN,
        changeOrigin: true,
      },
      '/ws/world': {
        target: WORLD_SERVER_ORIGIN,
        ws: true,
      },
      '/ws/runner': {
        target: WORLD_SERVER_ORIGIN,
        ws: true,
      },
    },
  },
});
