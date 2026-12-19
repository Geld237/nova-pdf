import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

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
        globIgnores: ['**/wllama-*.wasm', '**/lib-*.js'],
        runtimeCaching: [
          { urlPattern: /\/assets\/(wllama-.*\.wasm|lib-.*\.js)$/, handler: 'CacheFirst', options: { cacheName: 'nova-ai-engines' } },
        ],
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
      },
    }),
  ],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 6000 },
});
