import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const stockfishFiles = ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm'];
const require = createRequire(`${process.cwd()}/vite.config.ts`);
const stockfishDirectory = join(dirname(require.resolve('stockfish')), 'bin');

function stockfishAssets(): Plugin {
  return {
    name: 'stockfish-lite-assets',
    configureServer(server) {
      server.middlewares.use('/engine', (request, response, next) => {
        const fileName = basename(new URL(request.url || '/', 'http://localhost').pathname);
        if (!stockfishFiles.includes(fileName)) return next();
        response.setHeader('Content-Type', fileName.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        createReadStream(join(stockfishDirectory, fileName)).on('error', next).pipe(response);
      });
    },
    async generateBundle() {
      for (const fileName of stockfishFiles) {
        this.emitFile({
          type: 'asset',
          fileName: `engine/${fileName}`,
          source: await readFile(join(stockfishDirectory, fileName)),
        });
      }
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    stockfishAssets(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Pocket Board',
        short_name: 'Pocket Board',
        description: 'Offline chess study notebook',
        theme_color: '#0d0f12',
        background_color: '#0d0f12',
        display: 'standalone',
        orientation: 'portrait',
        icons: [
          { src: '/favicon.svg', sizes: '192x192', type: 'image/svg+xml', purpose: 'any' },
          { src: '/favicon.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,csv,html,json,svg,wasm,woff2,png,webp,webmanifest}'],
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
      },
    }),
  ],
});