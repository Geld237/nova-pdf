import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

/* Moteur d'OCR (tesseract.js) livré avec l'application : la reconnaissance de texte ne dépend plus
   d'un serveur externe pour son moteur. Seules les données de langue sont téléchargées, une fois. */
const OCR_FILES: Record<string, string> = {
  'ocr/worker.min.js': 'node_modules/tesseract.js/dist/worker.min.js',
  'ocr/tesseract-core-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
  'ocr/tesseract-core-simd-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'ocr/tesseract-core-relaxedsimd-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
};
function ocrEngine(): Plugin {
  return {
    name: 'nova-ocr-engine',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const key = Object.keys(OCR_FILES).find((k) => req.url?.split('?')[0].endsWith('/' + k));
        if (!key) return next();
        res.setHeader('Content-Type', 'text/javascript');
        res.end(readFileSync(new URL(OCR_FILES[key], import.meta.url)));
      });
    },
    generateBundle() {
      for (const [fileName, src] of Object.entries(OCR_FILES)) this.emitFile({ type: 'asset', fileName, source: readFileSync(new URL(src, import.meta.url)) });
    },
  };
}

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
let commit = process.env.GITHUB_SHA ?? '';
try {
  commit ||= execSync('git rev-parse HEAD').toString().trim();
} catch {
  /* pas de dépôt git */
}

// `base: './'` permet de servir l'app depuis n'importe quel sous-dossier (GitHub Pages).
export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT__: JSON.stringify(commit),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [
    react(),
    ocrEngine(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Nova PDF',
        short_name: 'Nova PDF',
        description: 'Lecteur PDF libre, rapide et privé, avec IA locale.',
        theme_color: '#3d52d5',
        background_color: '#f4f5f8',
        display: 'standalone',
        start_url: './',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Permet « Ouvrir avec Nova PDF » une fois l'app installée (Chrome/Edge)
        file_handlers: [{ action: './', accept: { 'application/pdf': ['.pdf'] } }],
        // Raccourcis (appui long sur l'icône sur Android, clic droit sur Windows/macOS)
        shortcuts: [
          { name: 'Scanner un document', short_name: 'Scanner', url: './?action=scan', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
          { name: 'Bibliothèque', short_name: 'Bibliothèque', url: './?action=library', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
          { name: 'Réviser mes fiches', short_name: 'Réviser', url: './?action=study', icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
        ],
      } as Record<string, unknown>,
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,mjs,wasm,woff2}', '**/*-latin-{400,700}-{normal,italic}-*.woff'],
        // Les moteurs d'IA (plusieurs Mo) ne sont téléchargés que si on utilise l'IA
        // (de même pour le moteur d'OCR, au premier usage de la reconnaissance de texte)
        globIgnores: ['**/wllama-*.wasm', '**/lib-*.js', 'ocr/**'],
        runtimeCaching: [
          { urlPattern: /\/assets\/(wllama-.*\.wasm|lib-.*\.js)$/, handler: 'CacheFirst', options: { cacheName: 'nova-ai-engines' } },
          { urlPattern: /\/ocr\/[^/]+\.js$/, handler: 'CacheFirst', options: { cacheName: 'nova-ocr-engine' } },
          // voix naturelles (Piper) : moteur ONNX et phonémiseur gardés après le premier usage
          { urlPattern: /^https:\/\/(cdnjs\.cloudflare\.com\/ajax\/libs\/onnxruntime-web|cdn\.jsdelivr\.net\/npm\/@diffusionstudio\/piper-wasm)\//, handler: 'CacheFirst', options: { cacheName: 'nova-tts-engine', cacheableResponse: { statuses: [0, 200] } } },
        ],
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
      },
    }),
  ],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 6000 },
});
