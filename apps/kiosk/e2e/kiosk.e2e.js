import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const live = process.env.CH_E2E_LIVE === "1";
const port = Number(process.env.CH_E2E_PORT || 58183);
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
  throw new Error(`Kiosk E2E server did not become ready at ${url}.`);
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  let submittedBody = null;
  if (!live) {
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());

      if (url.pathname.endsWith("/menu") && request.method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            categories: [{ id: "drinks", label: "Drinks" }],
            menu: [{
              id: "choco-float",
              name: "Choco Float",
              price: 39,
              image: null,
              category: "drinks",
              qtyAvailable: 12,
              inStock: true,
              desc: "Chocolate float drink."
            }]
          })
        });
        return;
      }

      if (url.pathname.endsWith("/orders") && request.method() === "POST") {
        submittedBody = request.postDataJSON();
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            orderId: "SAL-ORD-2026-00099",
            publicOrderNumber: "00099",
            displayOrderNumber: "00099",
            total: 39,
            currency: "PHP",
            paymentStatus: "UNPAID",
            fulfillmentStatus: "Awaiting Payment"
          })
        });
        return;
      }

      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: "Unexpected API request in Kiosk mock test." })
      });
    });
  }

  try {
    const menuResponsePromise = live
      ? page.waitForResponse((response) =>
          response.url().includes("/api/v1/menu") &&
          response.request().method() === "GET" &&
          response.ok()
        )
      : null;

    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

    let item;
    if (live) {
      const menuResponse = await menuResponsePromise;
      const payload = await menuResponse.json();
      item = (payload.menu || []).find((candidate) =>
        candidate.inStock !== false &&
        (candidate.qtyAvailable == null || Number(candidate.qtyAvailable) > 0)
      );
      assert.ok(item, "Live menu has no item with available stock for the Kiosk E2E order.");
    } else {
      item = { id: "choco-float", name: "Choco Float", price: 39 };
    }

    await page.getByRole("heading", { name: item.name, exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: `Add ${item.name} to order`, exact: true }).click();
    await page.getByRole("button", { name: /Review order:/i }).click();
    await page.getByRole("button", { name: /Submit Order/i }).click();

    const orderResponsePromise = page.waitForResponse((response) =>
      response.url().includes("/api/v1/orders") &&
      response.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Place order", exact: true }).click();
    const orderResponse = await orderResponsePromise;
    assert.equal(orderResponse.ok(), true, `Kiosk order request failed with HTTP ${orderResponse.status()}.`);
    const result = await orderResponse.json();

    assert.ok(result.orderId, "Kong did not return an order ID.");
    assert.ok(result.total != null && Number.isFinite(Number(result.total)), "Kong did not return an authoritative total.");
    assert.equal(typeof result.currency, "string", "Kong did not return an order currency.");

    if (!live) {
      assert.equal(submittedBody.items[0].id, item.id);
      assert.equal(submittedBody.items[0].quantity, 1);
      assert.equal(submittedBody.orderType, "dine-in");
    }

    const displayNumber = result.displayOrderNumber || result.publicOrderNumber || result.orderId;
    await page.getByText("Order submitted successfully.", { exact: true }).waitFor({ timeout: 10000 });
    await page.getByRole("heading", { name: `#${displayNumber}`, exact: true }).waitFor();
    await page.getByText("Payment Status: Unpaid (Pay at Counter)", { exact: true }).waitFor();

    assert.deepEqual(pageErrors, [], "Kiosk browser reported an uncaught page error.");
    console.log(`PASS Kiosk full order flow (${live ? "live Kong/Adapter/ERPNext" : "isolated API mock"}): ${displayNumber}, ${result.currency} ${Number(result.total).toFixed(2)}`);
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
