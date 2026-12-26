import { defineConfig } from '@playwright/test';

/**
 * Drives the desktop app itself, in its own window. The AI is a scripted
 * server on this machine, so the tests need no API key or internet access.
 * Build first: `npm run build && npm run e2e:desktop`.
 *
 * SUPERPROCESS_DESKTOP_APP can name a packaged executable to test instead of
 * the source tree. On Linux without a screen, run it under `xvfb-run -a`.
 */
export default defineConfig({
  testDir: 'e2e-desktop',
  outputDir: 'test-results/desktop',
  timeout: 90_000,
  // One window at a time: they would compete for the keyboard focus.
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
});
