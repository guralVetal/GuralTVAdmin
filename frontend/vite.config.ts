import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// The dev proxy follows PORT from backend/.env, so the backend port is configured in one place.
function backendTarget(): string {
  if (process.env.VITE_API_PROXY) return process.env.VITE_API_PROXY;
  const file = new URL('../backend/.env', import.meta.url);
  const port = existsSync(file) ? /^PORT=\s*(\d+)/m.exec(readFileSync(file, 'utf8'))?.[1] : undefined;
  return `http://localhost:${port ?? 4000}`;
}

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: backendTarget(), changeOrigin: false } },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks: (id) => (id.includes('node_modules/antd') || id.includes('node_modules/@ant-design') || id.includes('node_modules/rc-') ? 'antd' : undefined),
      },
    },
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
