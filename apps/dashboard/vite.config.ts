import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The dashboard is served by the Scenewright server under /dashboard/, and the
// dev server mirrors that path so links and the router basename stay the same.
export default defineConfig({
  base: '/dashboard/',
  plugins: [react(), tailwindcss()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  // One bundle for a local tool; zod and the shared schemas make it larger than Vite's default hint.
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  test: {
    environment: 'happy-dom',
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
  },
});
