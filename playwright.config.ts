import { defineConfig } from '@playwright/test';

const live = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './tests/browser',
  workers: 1,
  timeout: 40_000,
  use: {
    baseURL: live ?? 'http://127.0.0.1:5183',
    browserName: process.env.E2E_BROWSER === 'firefox' ? 'firefox' : 'chromium',
    viewport: { width: 1280, height: 800 },
    launchOptions: process.env.E2E_BROWSER === 'firefox' ? {} : { args: ['--enable-unsafe-swiftshader'] },
  },
  webServer: live ? undefined : { command: 'npm run dev', url: 'http://127.0.0.1:5183/sling-fight/', reuseExistingServer: !process.env.CI },
});
