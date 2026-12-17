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
const evidencePath = process.env.M5_FRONTEND_SMOKE_EVIDENCE;
const requireFromKds = createRequire(path.join(repoRoot, "apps", "kds", "package.json"));
const { chromium } = requireFromKds("@playwright/test");
const apps = [
  { name: "Kiosk", directory: "kiosk", port: Number(process.env.M5_KIOSK_PORT || 5183) },
  { name: "Cashier", directory: "cashier", port: Number(process.env.M5_CASHIER_PORT || 5184) },
  { name: "KDS", directory: "kds", port: Number(process.env.M5_KDS_PORT || 5185) },
  { name: "Status Board", directory: "status-board", port: Number(process.env.M5_STATUS_BOARD_PORT || 5186) },
];
const children = [];
const result = {
  passed: false,
  kong_origin: kongOrigin,
  host: `${os.type()} ${os.release()} (${os.version()})`,
  apps: [],
};
let browser;

function assertEnvironment() {
  if (!kongOrigin || !evidencePath) {
    throw new Error("M5_KONG_ORIGIN and M5_FRONTEND_SMOKE_EVIDENCE are required.");
  }
  if (apps.some(({ port }) => !Number.isInteger(port) || port < 1 || port > 65535)
      || new Set(apps.map(({ port }) => port)).size !== apps.length) {
    throw new Error("Frontend ports must be unique valid TCP ports.");
  }
  const parsed = new URL(kongOrigin);
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
    throw new Error("Frontend smoke is restricted to the isolated loopback Kong origin.");
  }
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

async function runBrowserSmoke(app, origin) {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const response = await page.goto(origin, { waitUntil: "domcontentloaded" });
  if (!response || response.status() !== 200) {
    throw new Error(`${app.name} page returned ${response?.status() ?? "no response"}.`);
  }
  await page.locator("#root").waitFor({ state: "attached" });
  await page.waitForTimeout(300);
  const appText = (await page.locator("#root").innerText()).trim();
  if (!appText) throw new Error(`${app.name} rendered an empty application root.`);

  const menuCheck = await page.evaluate(async () => {
    const response = await fetch("/api/v1/menu");
    const contentType = response.headers.get("content-type") || "";
    const body = contentType.includes("application/json") ? await response.json() : null;
    return {
      status: response.status,
      hasJsonBody: Boolean(body && typeof body === "object"),
    };
  });
  if (menuCheck.status !== 200 || !menuCheck.hasJsonBody) {
    throw new Error(`${app.name} Kong-proxied menu check failed: ${JSON.stringify(menuCheck)}.`);
  }
  if (pageErrors.length) {
    throw new Error(`${app.name} browser errors: ${pageErrors.join("; ")}`);
  }

  await page.close();
  return {
    app: app.name,
    port: app.port,
    page_status: response.status(),
    rendered_text_length: appText.length,
    kong_menu_status: menuCheck.status,
    proxied_api_path: "/api/v1/menu",
    browser_errors: pageErrors.length,
  };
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

  const origins = [];
  for (const app of apps) {
    const child = startVite(app);
    origins.push({ app, child, origin: await waitForVite(app, child) });
  }

  browser = await chromium.launch({ headless: true });
  for (const entry of origins) {
    result.apps.push(await runBrowserSmoke(entry.app, entry.origin));
  }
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

if (result.passed) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  process.stderr.write(`${JSON.stringify(result, null, 2)}\n`);
}
