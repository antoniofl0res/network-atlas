import { defineConfig } from 'vite';

const repositoryName = process.env.GITHUB_REPOSITORY?.split('/')[1];

export default defineConfig({
  // GitHub Pages serves project sites from /<repository>/; local previews stay at /.
  base: process.env.GITHUB_ACTIONS && repositoryName ? `/${repositoryName}/` : '/',
  server: { host: '127.0.0.1', port: 7100 },
  preview: { host: '127.0.0.1', port: 7100 },
  build: {
    // OneDrive can briefly lock the previous hashed assets during sync.
    emptyOutDir: false,
    chunkSizeWarningLimit: 650,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('node_modules/chart.js')) return 'chart';
          if (id.includes('node_modules/lucide')) return 'icons';
        },
      },
    },
  },
});
