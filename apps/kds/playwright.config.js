import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.M5_KDS_PORT || 5185);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("M5_KDS_PORT must be a valid TCP port.");
}

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  reporter: [["list"]],
  outputDir: "test-results",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop-chromium-mouse",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "pixel-7-touch-emulation",
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 1280, height: 900 },
      },
    },
  ],
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
