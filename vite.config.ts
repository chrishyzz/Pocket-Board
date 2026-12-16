import { createReadStream, existsSync } from 'node:fs';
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
const maiaModelPath = join(process.cwd(), 'node_modules/maia3-js/models/maia3_5m.onnx');

function localEngineAssets(): Plugin {
  return {
    name: 'local-chess-engine-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const fileName = basename(new URL(request.url || '/', 'http://localhost').pathname);
        const path = stockfishFiles.includes(fileName)
          ? join(stockfishDirectory, fileName)
          : fileName === 'maia3_5m.onnx'
            ? maiaModelPath
            : undefined;
        if (!path || !new URL(request.url || '/', 'http://localhost').pathname.startsWith('/engine/') && !new URL(request.url || '/', 'http://localhost').pathname.startsWith('/models/')) return next();
        response.setHeader('Content-Type', fileName.endsWith('.wasm') ? 'application/wasm' : fileName.endsWith('.onnx') ? 'application/octet-stream' : 'text/javascript');
        createReadStream(path).on('error', next).pipe(response);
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
      if (!existsSync(maiaModelPath)) throw new Error('Maia3 5m model is missing from node_modules.');
      this.emitFile({
        type: 'asset',
        fileName: 'models/maia3_5m.onnx',
        source: await readFile(maiaModelPath),
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    localEngineAssets(),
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
        globPatterns: ['**/*.{js,css,csv,html,json,svg,wasm,mjs,onnx,woff2,png,webp,webmanifest}'],
        maximumFileSizeToCacheInBytes: 32 * 1024 * 1024,
      },
    }),
  ],
  resolve: {
    alias: [
      { find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/wasm' },
    ],
  },
});