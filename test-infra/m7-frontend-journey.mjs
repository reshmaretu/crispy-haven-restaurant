import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, writeFileSync } from "node:fs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const kongOrigin = process.env.M5_KONG_ORIGIN;
const evidencePath = process.env.M5_M7_JOURNEY_EVIDENCE;
const requireFromKds = createRequire(path.join(repoRoot, "apps", "kds", "package.json"));
const { chromium } = requireFromKds("@playwright/test");
const apps = [
  { name: "Kiosk", directory: "kiosk", port: Number(process.env.M5_KIOSK_PORT || 5183) },
  { name: "Cashier", directory: "cashier", port: Number(process.env.M5_CASHIER_PORT || 5184) },
  { name: "KDS", directory: "kds", port: Number(process.env.M5_KDS_PORT || 5185) },
  { name: "Status Board", directory: "status-board", port: Number(process.env.M5_STATUS_BOARD_PORT || 5186) },
];
const appByName = new Map(apps.map((app) => [app.name, app]));
const children = [];
const result = {
  passed: false,
  kong_origin: kongOrigin,
  host: `${os.type()} ${os.release()} (${os.version()})`,
  physical_device: false,
  checks: [],
};
let browser;

function assertEnvironment() {
  if (!kongOrigin || !evidencePath) {
    throw new Error("M5_KONG_ORIGIN and M5_M7_JOURNEY_EVIDENCE are required.");
  }
  if (!process.env.M5_CASHIER_USER || !process.env.M5_CASHIER_PASSWORD
      || !process.env.M5_KITCHEN_USER || !process.env.M5_KITCHEN_PASSWORD) {
    throw new Error("Isolated Cashier and Kitchen test credentials are required.");
  }
  if (apps.some(({ port }) => !Number.isInteger(port) || port < 1 || port > 65535)
      || new Set(apps.map(({ port }) => port)).size !== apps.length) {
    throw new Error("Frontend ports must be unique valid TCP ports.");
  }
  const parsed = new URL(kongOrigin);
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
    throw new Error("M7 browser journey is restricted to the isolated loopback Kong origin.");
  }
}

function check(name, passed, details = {}) {
  result.checks.push({ name, passed, ...details });
  if (!passed) throw new Error(`M7 check failed: ${name}`);
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

async function waitForVite(app, child) {
  const origin = `http://127.0.0.1:${app.port}`;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`${app.name} Vite server exited early: ${child.output.stderr.join("")}`);
    }
    try {
      const response = await fetch(origin);
      if (response.status === 200) return origin;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`${app.name} Vite server did not become ready.`);
}

function startVite(app) {
  const appRoot = path.join(repoRoot, "apps", app.directory);
  const viteEntry = path.join(appRoot, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(viteEntry)) {
    throw new Error(`${app.name} Vite executable is missing at ${viteEntry}.`);
  }
  const child = spawn(process.execPath, [
    viteEntry,
    "--host", "127.0.0.1",
    "--port", String(app.port),
    "--strictPort",
  ], {
    cwd: appRoot,
    env: {
      ...process.env,
      KONG_URL: kongOrigin,
      VITE_USE_MOCK: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.output = { stdout: [], stderr: [] };
  child.stdout.on("data", (chunk) => child.output.stdout.push(chunk.toString()));
  child.stderr.on("data", (chunk) => child.output.stderr.push(chunk.toString()));
  children.push(child);
  return child;
}

async function checkViewport(page, appName, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(100);
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  check(`${appName} viewport ${width}x${height} has no horizontal overflow`,
    dimensions.document <= dimensions.viewport + 2 && dimensions.body <= dimensions.viewport + 2,
    dimensions);
}

async function signIn(page, username, password) {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function createKioskOrder(page, item) {
  await page.getByRole("button", { name: `Add ${item.name} to order`, exact: true }).click();
  await page.getByRole("button", { name: /Review order:/ }).click();
  await page.getByRole("button", { name: "Take-out", exact: true }).click();
  await page.getByRole("button", { name: /^Submit Order/ }).click();
  await page.locator(".modal-overlay .modal-btn-confirm").click();
}

async function recordPageErrors(page, errors, label) {
  page.on("pageerror", (error) => errors.push(`${label}: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) errors.push(`${label}: HTTP ${response.status()} ${response.url()}`);
  });
}

async function runJourney(origins) {
  const errors = [];
  const kiosk = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await recordPageErrors(kiosk, errors, "Kiosk");
  await kiosk.goto(origins.get("Kiosk"), { waitUntil: "domcontentloaded" });
  await kiosk.locator(".menu-screen").waitFor({ state: "visible" });

  const menuResult = await kiosk.evaluate(async () => {
    const response = await fetch("/api/v1/menu");
    return { status: response.status, body: await response.json() };
  });
  check("Kiosk fetches live menu through Kong", menuResult.status === 200
    && Array.isArray(menuResult.body.menu) && menuResult.body.menu.length > 0,
  { status: menuResult.status, item_count: menuResult.body.menu?.length || 0 });
  const item = menuResult.body.menu.find((entry) =>
    entry.id === process.env.M5_ITEM_CODE
      && entry.inStock
      && (entry.qtyAvailable == null || Number(entry.qtyAvailable) > 0)
  );
  if (!item) throw new Error("The isolated synthetic non-stock item is not orderable from the live menu.");

  await kiosk.waitForFunction(
    () => [...document.querySelectorAll(".product-card img")]
      .some((image) => image.complete && image.naturalWidth > 0),
    null,
    { timeout: 10_000 }
  );
  const imageResults = await kiosk.locator(".product-card img").evaluateAll((images) =>
    images.map((image) => ({
      src: image.currentSrc || image.src,
      loaded: image.complete && image.naturalWidth > 0,
      naturalWidth: image.naturalWidth,
    }))
  );
  const loadedImages = imageResults.filter((image) => image.loaded);
  check("Kiosk loads at least one menu image", loadedImages.length > 0,
    { image_count: imageResults.length, loaded_count: loadedImages.length });

  await checkViewport(kiosk, "Kiosk", 390, 844);
  await checkViewport(kiosk, "Kiosk", 1440, 900);
  const orderResponsePromise = kiosk.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/api/v1/orders")
      && response.request().method() === "POST"
  );
  orderResponsePromise.catch(() => {});
  await createKioskOrder(kiosk, item);
  const orderResponse = await orderResponsePromise;
  const order = await orderResponse.json();
  const orderNumber = String(order.displayOrderNumber || "");
  const orderId = String(order.orderId || "");
  check("Kiosk creates an order with a public ticket number", orderResponse.status() === 201
    && Boolean(orderId) && /^\d{5}$/.test(orderNumber),
  { http_status: orderResponse.status(), display_order_number: orderNumber });
  await kiosk.getByText(`#${orderNumber}`, { exact: true }).waitFor({ state: "visible" });

  const status = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await recordPageErrors(status, errors, "Status Board");
  await status.goto(origins.get("Status Board"), { waitUntil: "domcontentloaded" });
  await status.getByText(`#${orderNumber}`, { exact: true }).waitFor({ state: "visible", timeout: 15_000 });
  await checkViewport(status, "Status Board", 390, 844);
  await checkViewport(status, "Status Board", 1440, 900);
  check("Status Board projects the kiosk ticket number", true, { display_order_number: orderNumber });

  const cashier = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await recordPageErrors(cashier, errors, "Cashier");
  await cashier.goto(origins.get("Cashier"), { waitUntil: "domcontentloaded" });
  await signIn(cashier, process.env.M5_CASHIER_USER, process.env.M5_CASHIER_PASSWORD);
  await cashier.locator(".cashier-layout").waitFor({ state: "visible" });
  const cashierOrder = cashier.locator(".order-card").filter({ hasText: `#${orderNumber}` });
  await cashierOrder.waitFor({ state: "visible", timeout: 15_000 });
  await cashierOrder.click();
  const charge = cashier.locator("button.charge-button");
  await charge.waitFor({ state: "visible" });
  await charge.click();
  await cashier.getByRole("button", { name: /Cash Payment/ }).click();
  await cashier.getByRole("button", { name: /^Exact / }).click();
  const paymentResponsePromise = cashier.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/api/v1/orders/pay")
      && response.request().method() === "POST"
  );
  paymentResponsePromise.catch(() => {});
  await cashier.locator(".terminal-cash-actions .terminal-wallet__confirm").click();
  const paymentResponse = await paymentResponsePromise;
  check("Cashier records server-confirmed Cash payment", paymentResponse.status() === 200,
    { http_status: paymentResponse.status() });
  await cashier.locator(".payment-receipt").waitFor({ state: "visible", timeout: 15_000 });
  check("Cashier renders receipt after payment", true);
  const receiptBackdrop = cashier.locator(".payment-overlay__backdrop");
  if (await receiptBackdrop.count()) await receiptBackdrop.click({ position: { x: 8, y: 8 } });

  const kds = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await recordPageErrors(kds, errors, "KDS");
  await kds.goto(origins.get("KDS"), { waitUntil: "domcontentloaded" });
  await signIn(kds, process.env.M5_KITCHEN_USER, process.env.M5_KITCHEN_PASSWORD);
  await kds.locator(".kds-board").waitFor({ state: "visible" });
  const receivedCard = kds.locator(".kds-card").filter({ hasText: `#${orderNumber}` });
  await receivedCard.waitFor({ state: "visible", timeout: 15_000 });
  await receivedCard.getByRole("button", { name: "Start preparing" }).click();
  await kds.locator(".kds-modal").getByRole("button", { name: "Prepare", exact: true }).click();
  const preparingCard = kds.locator(".kds-card--preparing").filter({ hasText: `#${orderNumber}` });
  await preparingCard.waitFor({ state: "visible", timeout: 15_000 });
  const checklist = preparingCard.getByRole("checkbox").first();
  const checklistResponsePromise = kds.waitForResponse((response) =>
    new URL(response.url()).pathname.includes("/checklists/")
      && response.request().method() === "PATCH"
  );
  checklistResponsePromise.catch(() => {});
  await checklist.click();
  const checklistResponse = await checklistResponsePromise;
  await kds.waitForFunction((ticketNumber) => {
    const card = [...document.querySelectorAll(".kds-card--preparing")]
      .find((element) => element.innerText.includes(`#${ticketNumber}`));
    return card?.querySelector('input[type="checkbox"]')?.checked === true;
  }, orderNumber, { timeout: 15_000 });
  check("KDS persists the item checklist through the live API",
    checklistResponse.status() === 200 && await checklist.isChecked(),
    { http_status: checklistResponse.status() });
  await preparingCard.getByRole("button", { name: "Mark ready" }).click();
  await kds.locator(".kds-modal").getByRole("button", { name: "Ready", exact: true }).click();
  await kds.locator(".kds-card--ready").filter({ hasText: `#${orderNumber}` })
    .waitFor({ state: "visible", timeout: 15_000 });
  check("KDS completes checklist and marks the paid ticket READY", true,
    { display_order_number: orderNumber });

  await status.locator(".status-column--ready").getByText(`#${orderNumber}`, { exact: true })
    .waitFor({ state: "visible", timeout: 15_000 });
  check("Status Board moves the same ticket to READY", true, { display_order_number: orderNumber });

  await cashier.getByRole("radio", { name: "Ready", exact: true }).click();
  await cashierOrder.waitFor({ state: "visible", timeout: 15_000 });
  await cashierOrder.click();
  await cashier.getByRole("button", { name: "Hand over: complete", exact: true }).click();
  await cashier.getByRole("dialog").getByRole("button", { name: "Hand over", exact: true }).click();
  await cashier.getByRole("radio", { name: "All", exact: true }).click();
  await cashier.locator(".order-card").filter({ hasText: `#${orderNumber}` })
    .filter({ hasText: "Completed" }).waitFor({ state: "visible", timeout: 15_000 });
  await status.locator(".status-board").getByText(`#${orderNumber}`, { exact: true })
    .waitFor({ state: "detached", timeout: 15_000 });
  check("Cashier completes ready-order handover and removes the ticket from public status",
    true, { display_order_number: orderNumber });

  await cashier.close();
  await kds.close();
  await status.close();
  await kiosk.close();

  const offlineContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const offlineKiosk = await offlineContext.newPage();
  await recordPageErrors(offlineKiosk, errors, "Offline Kiosk");
  await offlineKiosk.goto(origins.get("Kiosk"), { waitUntil: "domcontentloaded" });
  await offlineKiosk.locator(".menu-screen").waitFor({ state: "visible" });
  const offlineItem = item;
  await offlineContext.setOffline(true);
  await offlineKiosk.waitForFunction(() => navigator.onLine === false);
  await createKioskOrder(offlineKiosk, offlineItem);
  await offlineKiosk.getByRole("heading", { name: "Order saved offline successfully." }).waitFor({ state: "visible" });
  const pendingBeforeReconnect = await offlineKiosk.evaluate(() => {
    const pending = localStorage.getItem("crispy-haven-kiosk:pending-orders");
    return pending ? JSON.parse(pending) : [];
  });
  check("Kiosk persists offline order locally before reconnect", pendingBeforeReconnect.length === 1,
    { pending_count: pendingBeforeReconnect.length });
  const replayRequestPromise = offlineKiosk.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith("/api/v1/orders")
      && request.method() === "POST"
      && request.postDataJSON()?.clientRef === pendingBeforeReconnect[0]?.clientRef
  );
  const replayResponsePromise = offlineKiosk.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/api/v1/orders")
      && response.request().method() === "POST"
      && response.request().postDataJSON()?.clientRef === pendingBeforeReconnect[0]?.clientRef
  );
  replayResponsePromise.catch(() => {});
  await offlineContext.setOffline(false);
  await replayRequestPromise;
  const replayResponse = await replayResponsePromise;
  const replayedOrder = await replayResponse.json();
  await offlineKiosk.waitForFunction(() => {
    const pending = localStorage.getItem("crispy-haven-kiosk:pending-orders");
    return !pending || JSON.parse(pending).length === 0;
  }, null, { timeout: 15_000 });
  check("Kiosk automatically replays offline order after reconnection",
    replayResponse.status() === 201 && Boolean(replayedOrder.orderId),
    { http_status: replayResponse.status(), public_order_number: replayedOrder.displayOrderNumber || null });
  result.browser_errors = errors;
  check("All four app pages complete journey without browser/server errors", errors.length === 0,
    { error_count: errors.length });
  await offlineContext.close();
}

async function stopViteServers() {
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill();
  }
  await Promise.all(children.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const timeout = setTimeout(resolve, 5_000);
    child.once("close", () => {
      clearTimeout(timeout);
      resolve();
    });
  })));
}

try {
  assertEnvironment();
  for (const app of apps) {
    if (!(await isPortAvailable(app.port))) {
      throw new Error(`${app.name} assigned port ${app.port} is already occupied; no existing process was changed.`);
    }
  }

  const origins = new Map();
  for (const app of apps) {
    const child = startVite(app);
    origins.set(app.name, await waitForVite(app, child));
  }
  browser = await chromium.launch({ headless: true });
  await runJourney(origins);
  result.passed = true;
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await stopViteServers();
  if (evidencePath) {
    writeFileSync(evidencePath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }
}

const output = `${JSON.stringify(result, null, 2)}\n`;
if (result.passed) process.stdout.write(output);
else process.stderr.write(output);
