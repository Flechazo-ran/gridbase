import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  use: {
    baseURL: process.env.TEST_E2E_WEB_ORIGIN ?? process.env.WEB_ORIGIN ?? "http://localhost:3100",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command: `API_PORT=${process.env.TEST_E2E_API_PORT ?? process.env.API_PORT ?? "3101"} pnpm dev:api`,
      url: `${process.env.TEST_E2E_API_ORIGIN ?? process.env.API_ORIGIN ?? "http://localhost:3101"}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `API_ORIGIN=${process.env.TEST_E2E_API_ORIGIN ?? process.env.API_ORIGIN ?? "http://localhost:3101"} pnpm --filter @internal-multitable/web exec next dev --port ${process.env.TEST_E2E_WEB_PORT ?? process.env.WEB_PORT ?? "3100"}`,
      url: process.env.TEST_E2E_WEB_ORIGIN ?? process.env.WEB_ORIGIN ?? "http://localhost:3100",
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
