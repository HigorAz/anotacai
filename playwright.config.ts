import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  timeout: 60_000,
  reporter: 'list',
  // One test.only would hide the others from CI.
  forbidOnly: Boolean(process.env.CI),
});
