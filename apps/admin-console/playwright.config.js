import { defineConfig, devices } from "../cashier/node_modules/@playwright/test/index.mjs";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  reporter: "list",
  outputDir: "test-results",
  use: {
    baseURL: "http://127.0.0.1:58187",
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"]
  },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 58187 --strictPort",
    url: "http://127.0.0.1:58187",
    env: { KONG_URL: "http://127.0.0.1:18803" },
    reuseExistingServer: false,
    timeout: 30000
  }
});
