import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// An empty HOST counts as unset, as it always has.
const host = process.env['HOST'];

const npmDompurify = fileURLToPath(import.meta.resolve('dompurify'));
const patchMonacoDompurifyAdvisory = {
  name: 'use-npm-dompurify',
  resolveId: (source: string, importer: string | undefined) =>
    source === './dompurify/dompurify.js' &&
    importer?.endsWith('/monaco-editor/esm/vs/base/browser/domSanitize.js')
      ? npmDompurify
      : null,
};

export default defineConfig({
  root: 'web',
  // `pre`: before Vite's own resolver, which would find the vendored file first.
  plugins: [react(), { ...patchMonacoDompurifyAdvisory, enforce: 'pre' }],
  optimizeDeps: { rolldownOptions: { plugins: [patchMonacoDompurifyAdvisory] } },
  build: { outDir: 'dist', emptyOutDir: true },
  // `npm run dev`: Vite (HMR) on 4317 (HOST overrides 127.0.0.1), API under `tsx watch` on API_PORT.
  server: {
    host: host === undefined || host === '' ? '127.0.0.1' : host,
    port: 4317,
    strictPort: true,
    // Match /api/ only: a bare '/api' prefix would also swallow web/api.ts.
    proxy: { '^/api/': `http://127.0.0.1:${process.env['API_PORT'] ?? 4318}` },
  },
});
