import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
const BASE_URL = `http://localhost:${PORT}`;
const isCI = !!process.env.CI;

export default defineConfig({
  testDir: "./e2e",
  // Seeds a few `places` rows in the local Supabase stack for the onboarding home picker (issue #55).
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
  },
  projects: [
    {
      // iPhone-sized viewport (390x844) in Chromium, so CI only needs one browser.
      name: "mobile-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 3,
      },
    },
  ],
  // Tests run against the production build. In CI the workflow runs `npm run build`
  // first; locally this builds too, unless a server is already running on PORT.
  webServer: {
    command: isCI
      ? `npm run start -- --port ${PORT}`
      : `npm run build && npm run start -- --port ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: !isCI,
    timeout: 180_000,
    // Never reach the real DeepSeek API from e2e, even when the shell exports a key: Today cards ask
    // POST /api/reasons on their own (issue #83). Specs that need an AI answer mock the route in the browser.
    env: { DEEPSEEK_API_KEY: "" },
  },
});
