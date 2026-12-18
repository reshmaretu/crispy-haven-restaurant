import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const live = process.env.CH_E2E_LIVE === "1";
const port = Number(process.env.CH_E2E_PORT || 58186);
const suppliedBaseUrl = process.env.CH_E2E_BASE_URL;
let serverProcess;

async function waitForServer(url) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch { /* Vite is still starting. */ }
    await delay(500);
  }
  throw new Error(`Status Board E2E server did not become ready at ${url}.`);
}

async function startServer() {
  if (suppliedBaseUrl) {
    const baseUrl = suppliedBaseUrl.replace(/\/$/, "");
    await waitForServer(baseUrl);
    return baseUrl;
  }

  const viteCli = resolve(appRoot, "node_modules", "vite", "bin", "vite.js");
  serverProcess = spawn(
    process.execPath,
    [viteCli, "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    {
      cwd: appRoot,
      env: {
        ...process.env,
        KONG_URL: process.env.KONG_URL || "http://127.0.0.1:18803",
        VITE_USE_MOCK: "false"
      },
      stdio: "ignore"
    }
  );

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForServer(baseUrl);
  return baseUrl;
}

async function main() {
  const baseUrl = await startServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  try {
    if (!live) {
      await page.route("**/api/v1/status", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            orders: [
              { category: "PAYMENT", publicOrderNumber: "00091", version: 1 },
              { category: "PREPARING", publicOrderNumber: "00092", version: 2 },
              { category: "READY", publicOrderNumber: "00093", version: 3 }
            ]
          })
        });
      });
    }

    const statusResponsePromise = live
      ? page.waitForResponse((response) =>
          response.url().includes("/api/v1/status") &&
          response.request().method() === "GET" &&
          response.ok()
        )
      : null;

    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    const statusResponse = live ? await statusResponsePromise : null;

    if (live) {
      const expectedOrder = process.env.CH_E2E_EXPECT_ORDER;
      if (expectedOrder) {
        await page.getByText(`#${expectedOrder}`, { exact: true }).waitFor({ timeout: 15000 });
      } else {
        const payload = await statusResponse.json();
        assert.ok(Array.isArray(payload.orders), "Live Status API did not return an orders array.");
      }
    } else {
      await page.getByRole("heading", { name: "Payment", exact: true }).waitFor();
      await page.getByRole("heading", { name: "Preparing", exact: true }).waitFor();
      await page.getByRole("heading", { name: "Ready", exact: true }).waitFor();
      await page.getByText("#00091", { exact: true }).waitFor();
      await page.getByText("#00092", { exact: true }).waitFor();
      await page.getByText("#00093", { exact: true }).waitFor();

      const pollPage = await context.newPage();
      let activePolls = 0;
      let maxConcurrentPolls = 0;
      const trackPollEnd = (request) => {
        if (!request.url().includes("/api/v1/status")) return;
        activePolls = Math.max(0, activePolls - 1);
      };
      pollPage.on("requestfinished", trackPollEnd);
      pollPage.on("requestfailed", trackPollEnd);
      await pollPage.route("**/api/v1/status", async (route) => {
        activePolls += 1;
        maxConcurrentPolls = Math.max(maxConcurrentPolls, activePolls);
        await delay(2500);
        try {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ orders: [] })
          });
        } catch { /* React StrictMode may abort its first development-only request. */ }
      });
      await pollPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
      // React StrictMode intentionally mounts effects twice in development. Let
      // that initial abort/replay settle before measuring interval overlap.
      await delay(3000);
      maxConcurrentPolls = activePolls;
      await delay(5600);
      assert.equal(
        maxConcurrentPolls,
        1,
        "Status polling must not overlap when a response takes longer than the polling interval."
      );
      await pollPage.close();
    }

    assert.deepEqual(pageErrors, [], "Status Board browser reported an uncaught page error.");

    if (!live) {
      const failedPage = await context.newPage();
      await failedPage.route("**/api/v1/status", (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Status source unavailable" })
        })
      );
      await failedPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await failedPage.getByText("Can't reach the order system. Retrying...", { exact: true }).waitFor();
      assert.equal(await failedPage.getByText("No active orders right now", { exact: true }).count(), 0);
      await failedPage.close();
    }

    console.log(`PASS Status Board status projection and fail-closed UI (${live ? "live Kong/Adapter/ERPNext" : "isolated API mock"}).`);
  } finally {
    await context.close();
    await browser.close();
    if (serverProcess && !serverProcess.killed) serverProcess.kill();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
