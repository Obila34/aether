/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// `base: './'` keeps every asset URL relative, so the same dist/ works as a hosted web app
// (Firebase Hosting) and as an unpacked Chrome extension (chrome-extension://<id>/index.html).
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: true,
    modulePreload: { polyfill: false }, // the polyfill is an inline script, which MV3 CSP forbids
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        // Hosted App Check bridge for the extension (see src/bridge/appcheckBridge.ts).
        bridge: fileURLToPath(new URL('./appcheck-bridge.html', import.meta.url)),
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/__tests__/**/*.test.ts'],
    restoreMocks: true,
  },
});
