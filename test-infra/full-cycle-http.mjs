import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const origin = process.env.M5_KONG_ORIGIN;
const runId = process.env.M5_RUN_ID;
const itemCode = process.env.M5_ITEM_CODE || "M5-SYNTHETIC-NON-STOCK";
const outputPath = process.env.M5_HTTP_EVIDENCE;
const credentials = {
  cashier: { username: process.env.M5_CASHIER_USER, password: process.env.M5_CASHIER_PASSWORD },
  kitchen: { username: process.env.M5_KITCHEN_USER, password: process.env.M5_KITCHEN_PASSWORD }
};
const sensitive = new Set(Object.values(credentials).flatMap((value) => [value.password]));
const evidence = {
  run_id: runId,
  origin,
  started_at: new Date().toISOString(),
  topology: "HTTP -> Kong -> Adapter -> ERPNext; no direct backend requests",
  steps: [],
  assertions: [],
  cases: {},
  failure: null
};

function sanitize(value) {
  if (typeof value === "string") {
    let result = value;
    for (const secret of sensitive) {
      if (secret) result = result.split(secret).join("[REDACTED]");
    }
    return result;
  }
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      if (/password|token|secret|capability/i.test(key)) return [key, "[REDACTED]"];
      if (key === "qrPayload") {
        try {
          const parsed = JSON.parse(child);
          return [key, { attemptId: parsed.attemptId, capability: "[REDACTED]" }];
        } catch {
          return [key, "[REDACTED]"];
        }
      }
      return [key, sanitize(child)];
    }));
  }
  return value;
}

function check(name, condition, details = null) {
  evidence.assertions.push({ name, passed: Boolean(condition), details: sanitize(details) });
  if (!condition) throw new Error(`Assertion failed: ${name}; ${JSON.stringify(sanitize(details))}`);
}

const contractFailures = [];
function checkContract(name, condition, details = null) {
  const passed = Boolean(condition);
  evidence.assertions.push({ name, passed, details: sanitize(details) });
  if (!passed) contractFailures.push(name);
}

async function request(name, method, path, { token, body, headers = {} } = {}) {
  const started = performance.now();
  let response;
  try {
    response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    evidence.steps.push({
      name,
      method,
      path,
      status: null,
      duration_ms: Number((performance.now() - started).toFixed(2)),
      network_error: {
        message: error.message,
        cause: error.cause ? {
          code: error.cause.code || null,
          message: error.cause.message || String(error.cause),
          address: error.cause.address || null,
          port: error.cause.port || null
        } : null
      }
    });
    throw error;
  }
  if (token) sensitive.add(token);
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  const step = {
    name,
    method,
    path,
    status: response.status,
    duration_ms: Number((performance.now() - started).toFixed(2)),
    request_body: sanitize(body),
    response_headers: Object.fromEntries(response.headers.entries()),
    response_body: sanitize(data)
  };
  evidence.steps.push(step);
  return { status: response.status, body: data, headers: response.headers, step };
}

async function requestBinary(name, path) {
  const started = performance.now();
  const response = await fetch(`${origin}${path}`, { headers: { Accept: "image/*" } });
  const bytes = Buffer.from(await response.arrayBuffer());
  const step = {
    name,
    method: "GET",
    path,
    status: response.status,
    duration_ms: Number((performance.now() - started).toFixed(2)),
    response_headers: Object.fromEntries(response.headers.entries()),
    response_body: {
      byteLength: bytes.length,
      prefix_hex: bytes.subarray(0, 16).toString("hex"),
      sha256: createHash("sha256").update(bytes).digest("hex")
    }
  };
  evidence.steps.push(step);
  return { status: response.status, body: bytes, headers: response.headers, step };
}

function expectStatus(result, expected, name) {
  check(name || `${result.step.name} status`, result.status === expected, {
    expected,
    actual: result.status,
    response: result.body
  });
}

async function login(role) {
  const result = await request(`${role} login`, "POST", "/api/v1/auth/login", { body: credentials[role] });
  expectStatus(result, 200);
  check(`${role} immutable user and role`, result.body.user?.username === credentials[role].username && result.body.user?.role === (role === "cashier" ? "cashier" : "kitchen_staff"), result.body.user);
  sensitive.add(result.body.token);
  return result.body.token;
}

async function resolveStaffOrder(label, publicOrderNumber) {
  const result = await request(`${label} staff lookup`, "GET", `/api/v1/orders?publicOrderNumber=${encodeURIComponent(publicOrderNumber)}`, { token: cashierToken });
  expectStatus(result, 200);
  check(`${label} unique staff lookup`, result.body.orders?.length === 1 && result.body.orders[0].publicOrderNumber === publicOrderNumber, result.body);
  return result.body.orders[0];
}

async function createOrderCase(label, suffix, quantity = 1) {
  const clientRef = `M5-${runId}-${suffix}`;
  const body = { orderType: "take-out", clientRef, items: [{ id: itemCode, quantity }] };
  const created = await request(`${label} create`, "POST", "/api/v1/orders", { body });
  expectStatus(created, 201);
  const publicOrderNumber = created.body.orderId;
  check(`${label} public pending response`, publicOrderNumber && created.body.paymentStatus === "PENDING", created.body);
  const staff = await resolveStaffOrder(label, publicOrderNumber);
  const orderId = staff.orderId;
  check(`${label} server-priced total`, staff.total === 125 * quantity && staff.paymentState === "PENDING", staff);
  return { orderId, publicOrderNumber, clientRef, createBody: body };
}

function expireDemoAttemptForValidation(attemptId) {
  const required = [
    "M5_COMPOSE_PROJECT",
    "M5_COMPOSE_DIRECTORY",
    "M5_COMPOSE_FILE",
    "M5_ENV_FILE",
    "M5_SITE"
  ];
  for (const name of required) {
    if (!process.env[name]) throw new Error(`Missing isolated test setting: ${name}`);
  }
  const kwargs = JSON.stringify({ run_id: runId, payment_attempt: attemptId });
  return execFileSync("docker", [
    "compose",
    "--project-name", process.env.M5_COMPOSE_PROJECT,
    "--project-directory", process.env.M5_COMPOSE_DIRECTORY,
    "--env-file", process.env.M5_ENV_FILE,
    "-f", process.env.M5_COMPOSE_FILE,
    "exec", "-T", "backend",
    "bench", "--site", process.env.M5_SITE,
    "execute",
    "crispy_haven.tests.full_cycle_validation.expire_demo_attempt_for_validation",
    "--kwargs", kwargs
  ], { encoding: "utf8", windowsHide: true });
}

function configureDemoPaymentFailureForValidation() {
  const required = [
    "M5_COMPOSE_PROJECT",
    "M5_COMPOSE_DIRECTORY",
    "M5_COMPOSE_FILE",
    "M5_ENV_FILE",
    "M5_SITE"
  ];
  for (const name of required) {
    if (!process.env[name]) throw new Error(`Missing isolated test setting: ${name}`);
  }
  if (
    process.env.M5_COMPOSE_PROJECT !== `m5-full-cycle-${runId}` ||
    process.env.M5_SITE !== `m5full-${runId}.local`
  ) {
    throw new Error("Refusing to configure a payment-failure scenario outside this run's disposable site.");
  }
  const compose = [
    "compose",
    "--project-name", process.env.M5_COMPOSE_PROJECT,
    "--project-directory", process.env.M5_COMPOSE_DIRECTORY,
    "--env-file", process.env.M5_ENV_FILE,
    "-f", process.env.M5_COMPOSE_FILE
  ];
  const kwargs = JSON.stringify({ run_id: runId });
  execFileSync("docker", [
    ...compose,
    "exec", "-T", "backend",
    "bench", "--site", process.env.M5_SITE,
    "execute",
    "crispy_haven.tests.full_cycle_validation.configure_demo_payment_failure_for_validation",
    "--kwargs", kwargs
  ], { encoding: "utf8", windowsHide: true });
  execFileSync("docker", [...compose, "restart", "backend"], {
    encoding: "utf8",
    windowsHide: true
  });
}

async function waitForKongBackend() {
  const deadline = Date.now() + 60_000;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/api/v1/menu`, {
        headers: { Accept: "application/json" }
      });
      if (response.status === 200) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Kong-to-ERPNext did not recover after the isolated scenario change: ${lastError}`);
}

async function readStatusEvent(name, publicOrderNumber, expectedCategory) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  const response = await fetch(`${origin}/api/v1/status/events`, {
    headers: { Accept: "text/event-stream" },
    signal: controller.signal
  });
  check(`${name} HTTP status`, response.status === 200, response.status);
  check(`${name} content type`, (response.headers.get("content-type") || "").includes("text/event-stream"), response.headers.get("content-type"));
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let found = null;
  try {
    while (!found) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() || "";
      for (const frame of frames) {
        const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
        if (!dataLine) continue;
        const event = JSON.parse(dataLine.slice(6));
        if (event.publicOrderNumber === publicOrderNumber) {
          found = event;
          break;
        }
      }
    }
  } finally {
    clearTimeout(timeout);
    controller.abort();
    try { await reader.cancel(); } catch {}
  }
  check(`${name} matching event`, Boolean(found), found);
  check(`${name} category`, found?.category === expectedCategory, found);
  check(
    `${name} public event contains the ticket number and no staff details`,
    /^\d{5}$/.test(found?.publicOrderNumber) &&
      Object.keys(found || {}).sort().join(",") === "category,eventId,publicOrderNumber,version",
    found
  );
  evidence.steps.push({
    name,
    method: "GET",
    path: "/api/v1/status/events",
    status: response.status,
    response_headers: Object.fromEntries(response.headers.entries()),
    event: sanitize(found)
  });
  return found;
}

let cashierToken;
let kitchenToken;
try {
  const health = await request("Kong health", "GET", "/health");
  expectStatus(health, 200);
  check("minimal liveness", health.body?.ok === true && Object.keys(health.body).length === 1, health.body);
  const readiness = await request("Kong readiness remains internal", "GET", "/ready");
  expectStatus(readiness, 404, "readiness is not exposed by Kong");
  const noAuth = await request("protected query requires JWT", "GET", "/api/v1/orders");
  expectStatus(noAuth, 401);
  const badAuth = await request("invalid JWT rejected", "GET", "/api/v1/orders", { token: "invalid.token.value" });
  expectStatus(badAuth, 401);
  const isCanonicalAuthError = (response) =>
    response.body?.error?.code === "AUTHENTICATION_REQUIRED" &&
    typeof response.body.error.message === "string" &&
    Object.keys(response.body).length === 1;
  check("missing JWT uses the shared error envelope", isCanonicalAuthError(noAuth), noAuth.body);
  check("invalid JWT uses the shared error envelope", isCanonicalAuthError(badAuth), badAuth.body);
  const admin = await request("Admin API remains unmatched", "GET", "/api/v1/admin");
  expectStatus(admin, 404);
  const checklistItemRead = await request(
    "unmounted checklist-item GET remains unmatched",
    "GET",
    "/api/v1/orders/ROUTE-PARITY/checklists/ITEM"
  );
  expectStatus(checklistItemRead, 404);
  const checklistCollectionUpdate = await request(
    "unmounted checklist-collection PATCH remains unmatched",
    "PATCH",
    "/api/v1/orders/ROUTE-PARITY/checklists",
    { body: { isComplete: true } }
  );
  expectStatus(checklistCollectionUpdate, 404);

  const wrongLogin = await request("wrong Kitchen password", "POST", "/api/v1/auth/login", {
    body: { username: credentials.kitchen.username, password: "definitely-wrong-synthetic-password" }
  });
  expectStatus(wrongLogin, 401);
  kitchenToken = await login("kitchen");
  cashierToken = await login("cashier");

  const menu = await request("public non-stock menu", "GET", "/api/v1/menu");
  expectStatus(menu, 200);
  const item = menu.body.menu?.find((entry) => entry.id === itemCode);
  check("synthetic non-stock item is available without a Bin", item?.inStock === true && item?.qtyAvailable === null && item?.price === 125, item);

  const kitchenOrders = await request("Kitchen cannot use Cashier query", "GET", "/api/v1/orders", { token: kitchenToken });
  expectStatus(kitchenOrders, 403);
  check("Cashier-only query denial uses the shared forbidden code", kitchenOrders.body?.error?.code === "FORBIDDEN", kitchenOrders.body);
  const cashierQueue = await request("Cashier cannot use Kitchen queue", "GET", "/api/v1/kitchen/queue", { token: cashierToken });
  expectStatus(cashierQueue, 403);
  check("Kitchen-only queue denial uses the shared forbidden code", cashierQueue.body?.error?.code === "FORBIDDEN", cashierQueue.body);

  const clientRef = `M5-${runId}-ORDER`;
  const createBody = { orderType: "take-out", clientRef, items: [{ id: itemCode, quantity: 2 }] };
  const created = await request("submit synthetic order", "POST", "/api/v1/orders", { body: createBody });
  expectStatus(created, 201);
  const publicOrderNumber = created.body.orderId;
  check("public order response is opaque and pending", publicOrderNumber && created.body.paymentStatus === "PENDING" && created.body.fulfillmentStatus === "Awaiting Payment", created.body);
  const duplicate = await request("exact order replay", "POST", "/api/v1/orders", { body: createBody });
  expectStatus(duplicate, 201);
  check("order replay reuses public reference", duplicate.body.orderId === publicOrderNumber, duplicate.body);
  const mismatch = await request("client reference payload mismatch", "POST", "/api/v1/orders", {
    body: { ...createBody, items: [{ id: itemCode, quantity: 1 }] }
  });
  expectStatus(mismatch, 409);
  check("changed idempotent payload uses the shared conflict exception", mismatch.body?.error?.code === "IDEMPOTENCY_CONFLICT", mismatch.body);

  const query = await request("Cashier resolves staff order ID", "GET", `/api/v1/orders?publicOrderNumber=${encodeURIComponent(publicOrderNumber)}`, { token: cashierToken });
  expectStatus(query, 200);
  check("exact order query returns one bounded order", query.body.orders?.length === 1 && query.body.orders[0].total === 250 && query.body.orders[0].paymentState === "PENDING", query.body);
  const orderId = query.body.orders[0].orderId;
  const ticketNumber = created.body.displayOrderNumber;
  check("staff order ID is distinct from public reference", orderId && orderId !== publicOrderNumber, { orderId, publicOrderNumber });
  evidence.business = { run_id: runId, client_reference: clientRef, public_order_number: publicOrderNumber, display_order_number: ticketNumber, sales_order: orderId };

  const statusPayment = await request("public PAYMENT snapshot", "GET", "/api/v1/status");
  expectStatus(statusPayment, 200);
  const paymentProjection = statusPayment.body.orders?.find((entry) => entry.publicOrderNumber === ticketNumber);
  check(
    "public PAYMENT projection contains the public ticket number and no staff details",
    paymentProjection?.category === "PAYMENT" &&
      /^\d{5}$/.test(paymentProjection.publicOrderNumber) &&
      Object.keys(paymentProjection).sort().join(",") === "category,publicOrderNumber,version" &&
      !JSON.stringify(paymentProjection).includes(publicOrderNumber),
    paymentProjection
  );
  await readStatusEvent("initial public SSE", ticketNumber, "PAYMENT");

  const earlyAccept = await request("Kitchen cannot accept before advance", "PATCH", `/api/v1/orders/${encodeURIComponent(orderId)}`, {
    token: kitchenToken, body: { fulfillmentStatus: "preparing" }
  });
  expectStatus(earlyAccept, 409);
  const kitchenPay = await request("Kitchen cannot pay", "POST", "/api/v1/orders/pay", {
    token: kitchenToken, body: { order_id: orderId, payment_type: "Cash" }
  });
  expectStatus(kitchenPay, 403);
  const attemptNoAuth = await request("payment attempt requires JWT", "POST", `/api/v1/orders/${encodeURIComponent(orderId)}/payment-attempts`, {
    body: { method: "Card", idempotencyKey: `M5-${runId}-PAY` }
  });
  expectStatus(attemptNoAuth, 401);

  const attemptPath = `/api/v1/orders/${encodeURIComponent(orderId)}/payment-attempts`;
  const attempt = await request("start simulated Card attempt", "POST", attemptPath, {
    token: cashierToken, body: { method: "Card", idempotencyKey: `M5-${runId}-PAY` }
  });
  expectStatus(attempt, 201);
  const attemptId = attempt.body.attemptId;
  check("attempt is pending, simulated, and server-priced", attempt.body.state === "PENDING" && attempt.body.amount === 250 && attempt.body.is_simulated === true, attempt.body);
  evidence.business.payment_attempt = attemptId;
  const attemptReplay = await request("exact payment-attempt replay", "POST", attemptPath, {
    token: cashierToken, body: { method: "Card", idempotencyKey: `M5-${runId}-PAY` }
  });
  expectStatus(attemptReplay, 200);
  check("attempt replay reuses attempt", attemptReplay.body.attemptId === attemptId, attemptReplay.body);
  const attemptMismatch = await request("payment-attempt method mismatch", "POST", attemptPath, {
    token: cashierToken, body: { method: "E-Wallet", idempotencyKey: `M5-${runId}-PAY` }
  });
  expectStatus(attemptMismatch, 409);

  const resolvePath = `/api/v1/orders/${encodeURIComponent(orderId)}/payment-attempts/${encodeURIComponent(attemptId)}/simulate-card`;
  const resolved = await request("resolve server-owned Card simulation", "POST", resolvePath, { token: cashierToken, body: {} });
  expectStatus(resolved, 200);
  check("simulation succeeds without provider-settlement claim", resolved.body.state === "SUCCEEDED" && resolved.body.is_simulated === true, resolved.body);
  const resolvedReplay = await request("exact Card result replay", "POST", resolvePath, { token: cashierToken, body: {} });
  expectStatus(resolvedReplay, 200);
  check("Card result replay is stable", resolvedReplay.body.attemptId === attemptId && resolvedReplay.body.state === "SUCCEEDED", resolvedReplay.body);

  const queue = await request("Kitchen queue after verified simulated advance", "GET", "/api/v1/kitchen/queue", { token: kitchenToken });
  expectStatus(queue, 200);
  const queued = queue.body.orders?.find((entry) => entry.orderId === orderId);
  check("Kitchen queue is eligible and minimal", queued?.status === "Awaiting Kitchen" && !("paymentEntry" in queued) && !("customer" in queued), queued);
  const statusPreparing = await request("public PREPARING snapshot", "GET", "/api/v1/status");
  expectStatus(statusPreparing, 200);
  check("Awaiting Kitchen maps to PREPARING", statusPreparing.body.orders?.find((entry) => entry.publicOrderNumber === ticketNumber)?.category === "PREPARING", statusPreparing.body);

  const acceptPath = `/api/v1/orders/${encodeURIComponent(orderId)}`;
  const accepted = await request("Kitchen accepts non-stock order", "PATCH", acceptPath, { token: kitchenToken, body: { fulfillmentStatus: "preparing" } });
  expectStatus(accepted, 200);
  check("acceptance submits invoice without Material Issue", accepted.body.order?.status === "Preparing" && accepted.body.order?.sales_invoice && !accepted.body.order?.stock_entry && accepted.body.order?.payment_status === "SIMULATED", accepted.body);
  const invoiceNumber = accepted.body.order.sales_invoice;
  const acceptedReplay = await request("Kitchen acceptance replay", "PATCH", acceptPath, { token: kitchenToken, body: { fulfillmentStatus: "preparing" } });
  expectStatus(acceptedReplay, 200);
  check("acceptance replay reuses invoice and no stock entry", acceptedReplay.body.order?.sales_invoice === invoiceNumber && !acceptedReplay.body.order?.stock_entry, acceptedReplay.body);

  const checklists = await request("read Kitchen checklist", "GET", `/api/v1/orders/${encodeURIComponent(orderId)}/checklists`, { token: kitchenToken });
  expectStatus(checklists, 200);
  check("one required incomplete checklist exists", checklists.body.checklists?.length === 1 && checklists.body.checklists[0].isRequired === true && checklists.body.checklists[0].isComplete === false, checklists.body);
  const checklistId = checklists.body.checklists[0].id;
  const checklistPath = `/api/v1/orders/${encodeURIComponent(orderId)}/checklists/${encodeURIComponent(checklistId)}`;
  const unauthenticatedChecklistRead = await request("checklist collection requires JWT", "GET", `/api/v1/orders/${encodeURIComponent(orderId)}/checklists`);
  expectStatus(unauthenticatedChecklistRead, 401);
  const unauthenticatedChecklistUpdate = await request("checklist item update requires JWT", "PATCH", checklistPath, { body: { isComplete: true } });
  expectStatus(unauthenticatedChecklistUpdate, 401);
  const checklistItemReadOvermatch = await request("GET checklist item does not match Kong route", "GET", checklistPath);
  expectStatus(checklistItemReadOvermatch, 404);
  const checklistCollectionUpdateOvermatch = await request("PATCH checklist collection does not match Kong route", "PATCH", `/api/v1/orders/${encodeURIComponent(orderId)}/checklists`, { body: { isComplete: true } });
  expectStatus(checklistCollectionUpdateOvermatch, 404);
  const earlyReady = await request("READY blocked by incomplete checklist", "PATCH", acceptPath, { token: kitchenToken, body: { fulfillmentStatus: "ready" } });
  expectStatus(earlyReady, 409);
  const cashierChecklist = await request("Cashier cannot update Kitchen checklist", "PATCH", checklistPath, { token: cashierToken, body: { isComplete: true } });
  expectStatus(cashierChecklist, 403);
  const concurrentChecklistWrites = await Promise.all([
    request("concurrent Kitchen checklist completion A", "PATCH", checklistPath, { token: kitchenToken, body: { isComplete: true } }),
    request("concurrent Kitchen checklist completion B", "PATCH", checklistPath, { token: kitchenToken, body: { isComplete: true } })
  ]);
  check(
    "concurrent checklist writes are bounded and at least one succeeds",
    concurrentChecklistWrites.some((result) => result.status === 200) &&
      concurrentChecklistWrites.every((result) => [200, 409].includes(result.status)) &&
      concurrentChecklistWrites
        .filter((result) => result.status === 409)
        .every((result) => result.body.error?.code === "STATE_CONFLICT"),
    concurrentChecklistWrites.map((result) => ({ status: result.status, body: result.body }))
  );
  check(
    "concurrent checklist writes converge to completed state",
    concurrentChecklistWrites.some((result) => result.status === 200 && result.body.checklist?.isComplete === true),
    concurrentChecklistWrites.map((result) => result.body.checklist)
  );
  const authoritativeChecklist = await request("read checklist after concurrent updates", "GET", `/api/v1/orders/${encodeURIComponent(orderId)}/checklists`, { token: kitchenToken });
  expectStatus(authoritativeChecklist, 200);
  check(
    "authoritative checklist retains concurrent completion",
    authoritativeChecklist.body.checklists?.some((entry) => entry.id === checklistId && entry.isComplete === true),
    authoritativeChecklist.body
  );
  const checklistReplay = await request("checklist value replay", "PATCH", checklistPath, { token: kitchenToken, body: { isComplete: true } });
  expectStatus(checklistReplay, 200);

  const concurrentReadyRequests = await Promise.all([
    request("concurrent Kitchen READY transition A", "PATCH", acceptPath, { token: kitchenToken, body: { fulfillmentStatus: "ready" } }),
    request("concurrent Kitchen READY transition B", "PATCH", acceptPath, { token: kitchenToken, body: { fulfillmentStatus: "ready" } })
  ]);
  const acceptedReadyRequests = concurrentReadyRequests.filter((result) => result.status === 200);
  check(
    "concurrent READY transitions preserve the server-confirmed READY state",
    acceptedReadyRequests.length > 0
      && concurrentReadyRequests.every((result) => [200, 409].includes(result.status))
      && acceptedReadyRequests.every((result) => result.body.order?.status === "Ready"),
    concurrentReadyRequests.map((result) => ({ status: result.status, order: result.body.order }))
  );
  const ready = acceptedReadyRequests[0];
  const readyQueue = await request("Kitchen queue retains READY order", "GET", "/api/v1/kitchen/queue", { token: kitchenToken });
  expectStatus(readyQueue, 200);
  check("READY order remains visible in KDS", readyQueue.body.orders?.some((entry) => entry.orderId === orderId && entry.status === "Ready"), readyQueue.body);
  const stalePreparing = await request("stale KDS backward request", "PATCH", acceptPath, { token: kitchenToken, body: { fulfillmentStatus: "preparing" } });
  expectStatus(stalePreparing, 200);
  check("stale backward request returns server-confirmed READY state", stalePreparing.body.order?.status === "Ready", stalePreparing.body);
  const queueAfterStale = await request("KDS queue after stale request", "GET", "/api/v1/kitchen/queue", { token: kitchenToken });
  expectStatus(queueAfterStale, 200);
  check("stale request leaves READY order in KDS", queueAfterStale.body.orders?.some((entry) => entry.orderId === orderId && entry.status === "Ready"), queueAfterStale.body);
  const statusReady = await request("public READY snapshot", "GET", "/api/v1/status");
  expectStatus(statusReady, 200);
  check("READY public projection", statusReady.body.orders?.find((entry) => entry.publicOrderNumber === ticketNumber)?.category === "READY", statusReady.body);
  await readStatusEvent("READY public SSE", ticketNumber, "READY");
  const kitchenComplete = await request("Kitchen cannot complete", "PATCH", acceptPath, { token: kitchenToken, body: { fulfillmentStatus: "completed" } });
  expectStatus(kitchenComplete, 403);

  const completed = await request("Cashier completes order", "PATCH", acceptPath, { token: cashierToken, body: { fulfillmentStatus: "completed" } });
  expectStatus(completed, 200);
  check("order completes with simulated accounting", completed.body.order?.status === "Completed" && completed.body.order?.payment_status === "SIMULATED", completed.body);
  const completedReplay = await request("completion replay fails closed", "PATCH", acceptPath, { token: cashierToken, body: { fulfillmentStatus: "completed" } });
  expectStatus(completedReplay, 409);
  const terminalStatus = await request("terminal order leaves public snapshot", "GET", "/api/v1/status");
  expectStatus(terminalStatus, 200);
  check("completed order is not publicly active", !terminalStatus.body.orders?.some((entry) => entry.publicOrderNumber === ticketNumber), terminalStatus.body);

  const history = await request("Cashier status history", "GET", `/api/v1/orders/${encodeURIComponent(orderId)}/status-history`, { token: cashierToken });
  expectStatus(history, 200);
  check("status history is ordered and minimal", history.body.events?.map((event) => event.status).join("|") === "Awaiting Payment|Awaiting Kitchen|Preparing|Ready|Completed" && history.body.events.every((event) => Object.keys(event).sort().join(",") === "eventId,occurredAt,status"), history.body);
  const receipt = await request("Cashier receipt", "GET", `/api/v1/orders/${encodeURIComponent(orderId)}/receipt`, { token: cashierToken });
  expectStatus(receipt, 200);
  check("receipt is authoritative and simulated", receipt.body.invoiceNumber === invoiceNumber && receipt.body.totals?.total === 250 && receipt.body.is_simulated === true && receipt.body.simulationLabel === "SIMULATED — NOT PROVIDER SETTLED" && !("payment_entry" in receipt.body), receipt.body);
  const kitchenReceipt = await request("Kitchen cannot read receipt", "GET", `/api/v1/orders/${encodeURIComponent(orderId)}/receipt`, { token: kitchenToken });
  expectStatus(kitchenReceipt, 403);

  const refundPath = `/api/v1/orders/${encodeURIComponent(orderId)}/refund`;
  const refundRequest = {
    reason: "Synthetic isolated full-refund acceptance validation.",
    idempotencyKey: `M5-${runId}-FULL-REFUND-ORDER`,
    confirmFullRefund: true
  };
  const refunded = await request("Cashier refunds completed order", "POST", refundPath, {
    token: cashierToken,
    body: refundRequest
  });
  expectStatus(refunded, 200);
  check(
    "full refund is accounted and explicitly simulated",
    refunded.body.order?.payment_status === "REFUNDED"
      && refunded.body.order?.refund?.credit_note
      && refunded.body.order?.refund?.payment_entry
      && refunded.body.order?.refund?.amount === 250
      && refunded.body.order?.refund?.simulated === true
      && refunded.body.order?.refund?.simulation_label === "SIMULATED — NOT PROVIDER SETTLED"
      && refunded.body.order?.replayed === false,
    refunded.body
  );
  const refundReplay = await request("full refund idempotent replay", "POST", refundPath, {
    token: cashierToken,
    body: refundRequest
  });
  expectStatus(refundReplay, 200);
  check(
    "refund replay returns the same credit note and payment entry",
    refundReplay.body.order?.replayed === true
      && refundReplay.body.order?.refund?.credit_note === refunded.body.order?.refund?.credit_note
      && refundReplay.body.order?.refund?.payment_entry === refunded.body.order?.refund?.payment_entry,
    refundReplay.body
  );
  const kitchenRefund = await request("Kitchen cannot issue a refund", "POST", refundPath, {
    token: kitchenToken,
    body: { ...refundRequest, idempotencyKey: `M5-${runId}-KITCHEN-REFUND-NEG` }
  });
  expectStatus(kitchenRefund, 403);

  const image = await requestBinary("public synthetic item image", `/api/v1/menu/image/${encodeURIComponent(itemCode)}`);
  expectStatus(image, 200);
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  check("image proxy returns PNG content", (image.headers.get("content-type") || "").startsWith("image/png") && image.body.subarray(0, pngSignature.length).equals(pngSignature), image.step.response_body);
  const missingImage = await request("missing image fails closed", "GET", "/api/v1/menu/image/M5-MISSING-ITEM");
  expectStatus(missingImage, 404);
  check("missing menu image uses the shared not-found code", missingImage.body?.error?.code === "NOT_FOUND", missingImage.body);

  const modifiedCase = await createOrderCase("modification", "MODIFY");
  evidence.cases.modification = { sales_order: modifiedCase.orderId, public_order_number: modifiedCase.publicOrderNumber };
  const modified = await request("modify unpaid non-stock order", "PATCH", `/api/v1/orders/${encodeURIComponent(modifiedCase.orderId)}`, {
    token: cashierToken, body: { items: [{ id: itemCode, quantity: 2 }] }
  });
  expectStatus(modified, 200);
  check("non-stock modification updates quantity and total", modified.body.order?.total === 250 && modified.body.order?.items?.[0]?.quantity === 2, modified.body);
  const modifiedReplay = await request("unchanged non-stock modification replay", "PATCH", `/api/v1/orders/${encodeURIComponent(modifiedCase.orderId)}`, {
    token: cashierToken, body: { items: [{ id: itemCode, quantity: 2 }] }
  });
  expectStatus(modifiedReplay, 200);
  check("non-stock modification replay remains stable", modifiedReplay.body.order?.total === 250 && modifiedReplay.body.order?.items?.[0]?.quantity === 2, modifiedReplay.body);
  const voidBody = { reason: "Synthetic M5 unpaid void verification.", idempotencyKey: `M5-${runId}-MODIFY-VOID` };
  const voided = await request("void modified unpaid order", "POST", `/api/v1/orders/${encodeURIComponent(modifiedCase.orderId)}/void`, { token: cashierToken, body: voidBody });
  expectStatus(voided, 200);
  check("unpaid void reaches terminal status", voided.body.status === "Voided" && voided.body.orderId === modifiedCase.orderId && voided.body.updatedAt, voided.body);
  const voidReplay = await request("exact unpaid void replay", "POST", `/api/v1/orders/${encodeURIComponent(modifiedCase.orderId)}/void`, { token: cashierToken, body: voidBody });
  expectStatus(voidReplay, 200);
  check("void replay is stable", voidReplay.body.orderId === modifiedCase.orderId && voidReplay.body.status === "Voided" && voidReplay.body.updatedAt === voided.body.updatedAt, voidReplay.body);
  const voidMismatch = await request("void idempotency mismatch", "POST", `/api/v1/orders/${encodeURIComponent(modifiedCase.orderId)}/void`, {
    token: cashierToken, body: { ...voidBody, reason: "A different synthetic reason." }
  });
  expectStatus(voidMismatch, 409);

  const offlineBody = {
    operationId: `M5-${runId}-OFFLINE-OP`,
    deviceId: `M5-DEVICE-${runId}`,
    operation: "create",
    payload: { orderType: "dine-in", clientRef: `M5-${runId}-OFFLINE`, items: [{ id: itemCode, quantity: 1 }] }
  };
  const offline = await request("offline create", "POST", "/api/v1/offline/operations", { body: offlineBody });
  expectStatus(offline, 200);
  check("offline create commits once", offline.body.status === "COMMITTED" && offline.body.replayed === false && offline.body.order?.orderId, offline.body);
  const offlineReplay = await request("offline exact replay", "POST", "/api/v1/offline/operations", { body: offlineBody });
  expectStatus(offlineReplay, 200);
  check("offline replay reuses operation and order", offlineReplay.body.replayed === true && offlineReplay.body.order?.orderId === offline.body.order.orderId, offlineReplay.body);
  const offlineMismatch = await request("offline payload mismatch", "POST", "/api/v1/offline/operations", {
    body: { ...offlineBody, payload: { ...offlineBody.payload, items: [{ id: itemCode, quantity: 2 }] } }
  });
  expectStatus(offlineMismatch, 409);
  const offlineEdit = await request("offline edit remains deferred", "POST", "/api/v1/offline/operations", {
    token: cashierToken,
    body: { ...offlineBody, operationId: `M5-${runId}-OFFLINE-EDIT`, operation: "edit", payload: {} }
  });
  expectStatus(offlineEdit, 403);
  const offlineStaff = await resolveStaffOrder("offline", offline.body.order.orderId);
  evidence.cases.offline = { sales_order: offlineStaff.orderId, public_order_number: offlineStaff.publicOrderNumber, operation_id: offlineBody.operationId };

  const cancelCase = await createOrderCase("E-Wallet cancel", "EWALLET-CANCEL");
  const cancelAttemptPath = `/api/v1/orders/${encodeURIComponent(cancelCase.orderId)}/payment-attempts`;
  const cancelAttempt = await request("start E-Wallet cancellation attempt", "POST", cancelAttemptPath, {
    token: cashierToken, body: { method: "E-Wallet", idempotencyKey: `M5-${runId}-EWALLET-CANCEL` }
  });
  expectStatus(cancelAttempt, 201);
  const cancelAttemptId = cancelAttempt.body.attemptId;
  const cancelQr = await request("E-Wallet cancellation QR", "POST", `${cancelAttemptPath}/${encodeURIComponent(cancelAttemptId)}/qr`, { token: cashierToken, body: {} });
  expectStatus(cancelQr, 200);
  const cancelCapability = JSON.parse(cancelQr.body.qrPayload).capability;
  sensitive.add(cancelCapability);
  const cancelResultPath = `/api/v1/demo/payment-attempts/${encodeURIComponent(cancelAttemptId)}/result`;
  const invalidCapability = await request("malformed E-Wallet capability rejected", "POST", cancelResultPath, { headers: { Authorization: "Bearer invalid" }, body: {} });
  expectStatus(invalidCapability, 401);
  const cancelPath = `${cancelAttemptPath}/${encodeURIComponent(cancelAttemptId)}/cancel`;
  const cancelledAttempt = await request("cancel pending E-Wallet attempt", "POST", cancelPath, { token: cashierToken, body: {} });
  expectStatus(cancelledAttempt, 200);
  check("E-Wallet attempt is cancelled without settlement", cancelledAttempt.body.state === "CANCELED" && cancelledAttempt.body.is_simulated === true, cancelledAttempt.body);
  const cancelReplay = await request("E-Wallet cancellation replay", "POST", cancelPath, { token: cashierToken, body: {} });
  expectStatus(cancelReplay, 200);
  const cancelledResult = await request("cancelled E-Wallet result rejected", "POST", cancelResultPath, { headers: { Authorization: `EWalletCapability ${cancelCapability}` }, body: {} });
  expectStatus(cancelledResult, 401);
  const cancelledVoid = await request("void unpaid E-Wallet cancellation order", "POST", `/api/v1/orders/${encodeURIComponent(cancelCase.orderId)}/void`, {
    token: cashierToken, body: { reason: "Synthetic cancelled-attempt cleanup.", idempotencyKey: `M5-${runId}-EWALLET-CANCEL-VOID` }
  });
  expectStatus(cancelledVoid, 200);
  evidence.cases.ewallet_cancel = { sales_order: cancelCase.orderId, payment_attempt: cancelAttemptId };

  const ewalletCase = await createOrderCase("E-Wallet success", "EWALLET");
  const ewalletAttemptPath = `/api/v1/orders/${encodeURIComponent(ewalletCase.orderId)}/payment-attempts`;
  const ewalletAttempt = await request("start E-Wallet success attempt", "POST", ewalletAttemptPath, {
    token: cashierToken, body: { method: "E-Wallet", idempotencyKey: `M5-${runId}-EWALLET-PAY` }
  });
  expectStatus(ewalletAttempt, 201);
  const ewalletAttemptId = ewalletAttempt.body.attemptId;
  const ewalletQr = await request("E-Wallet attempt-bound QR", "POST", `${ewalletAttemptPath}/${encodeURIComponent(ewalletAttemptId)}/qr`, { token: cashierToken, body: {} });
  expectStatus(ewalletQr, 200);
  const qrPayload = JSON.parse(ewalletQr.body.qrPayload);
  check("QR binds the exact attempt and expiry", qrPayload.attemptId === ewalletAttemptId && /^[a-f0-9]{64}$/.test(qrPayload.capability) && Number.isFinite(Date.parse(ewalletQr.body.expiresAt)), { attemptId: qrPayload.attemptId, expiresAt: ewalletQr.body.expiresAt });
  sensitive.add(qrPayload.capability);
  const ewalletResultPath = `/api/v1/demo/payment-attempts/${encodeURIComponent(ewalletAttemptId)}/result`;
  const wrongCapability = await request("unknown E-Wallet capability rejected", "POST", ewalletResultPath, { headers: { Authorization: `EWalletCapability ${"0".repeat(64)}` }, body: {} });
  expectStatus(wrongCapability, 401);
  const mismatchedCapability = await request("cross-attempt E-Wallet capability rejected", "POST", cancelResultPath, { headers: { Authorization: `EWalletCapability ${qrPayload.capability}` }, body: {} });
  expectStatus(mismatchedCapability, 409);
  const unchangedAfterMismatch = await resolveStaffOrder("mismatched E-Wallet result", ewalletCase.publicOrderNumber);
  check("mismatched result leaves E-Wallet order unpaid", unchangedAfterMismatch.status === "Awaiting Payment" && unchangedAfterMismatch.paymentState === "PENDING", unchangedAfterMismatch);
  const ewalletResolved = await request("resolve E-Wallet with attempt capability", "POST", ewalletResultPath, { headers: { Authorization: `EWalletCapability ${qrPayload.capability}` }, body: {} });
  expectStatus(ewalletResolved, 200);
  check("E-Wallet success is simulated", ewalletResolved.body.state === "SUCCEEDED" && ewalletResolved.body.is_simulated === true, ewalletResolved.body);
  const ewalletResultReplay = await request("E-Wallet result replay", "POST", ewalletResultPath, { headers: { Authorization: `EWalletCapability ${qrPayload.capability}` }, body: {} });
  expectStatus(ewalletResultReplay, 200);
  check("duplicate result retry is an idempotent no-op", ewalletResultReplay.body.state === ewalletResolved.body.state && ewalletResultReplay.body.is_simulated === true, ewalletResultReplay.body);
  const ewalletStaff = await resolveStaffOrder("E-Wallet paid", ewalletCase.publicOrderNumber);
  check("E-Wallet advance is authoritative", ewalletStaff.status === "Awaiting Kitchen" && ewalletStaff.paymentState === "SIMULATED", ewalletStaff);
  const ewalletAccepted = await request("Kitchen accepts the paid E-Wallet order", "PATCH", `/api/v1/orders/${encodeURIComponent(ewalletCase.orderId)}`, { token: kitchenToken, body: { fulfillmentStatus: "preparing" } });
  expectStatus(ewalletAccepted, 200);
  check("E-Wallet acceptance submits invoice without stock", ewalletAccepted.body.order?.status === "Preparing" && ewalletAccepted.body.order?.sales_invoice && !ewalletAccepted.body.order?.stock_entry, ewalletAccepted.body);
  evidence.cases.ewallet_success = { sales_order: ewalletCase.orderId, payment_attempt: ewalletAttemptId, sales_invoice: ewalletAccepted.body.order.sales_invoice };

  const ewalletRejectCase = await createOrderCase("Paid E-Wallet rejection", "EWALLET-REJECT");
  const rejectAttemptPath = `/api/v1/orders/${encodeURIComponent(ewalletRejectCase.orderId)}/payment-attempts`;
  const rejectAttempt = await request("start paid E-Wallet rejection attempt", "POST", rejectAttemptPath, {
    token: cashierToken, body: { method: "E-Wallet", idempotencyKey: `M5-${runId}-EWALLET-REJECT-PAY` }
  });
  expectStatus(rejectAttempt, 201);
  const rejectAttemptId = rejectAttempt.body.attemptId;
  const rejectQr = await request("paid rejection E-Wallet QR", "POST", `${rejectAttemptPath}/${encodeURIComponent(rejectAttemptId)}/qr`, { token: cashierToken, body: {} });
  expectStatus(rejectQr, 200);
  const rejectCapability = JSON.parse(rejectQr.body.qrPayload).capability;
  sensitive.add(rejectCapability);
  const rejectResultPath = `/api/v1/demo/payment-attempts/${encodeURIComponent(rejectAttemptId)}/result`;
  const rejectPayment = await request("resolve paid rejection E-Wallet", "POST", rejectResultPath, {
    headers: { Authorization: `EWalletCapability ${rejectCapability}` }, body: {}
  });
  expectStatus(rejectPayment, 200);
  check("rejection fixture has a submitted simulated E-Wallet advance", rejectPayment.body.state === "SUCCEEDED" && rejectPayment.body.is_simulated === true, rejectPayment.body);
  const paidRejectBody = { reason: "Kitchen could not safely prepare the paid order.", idempotencyKey: `M5-${runId}-EWALLET-REJECT` };
  const paidReject = await request("paid simulated Kitchen rejection", "POST", `/api/v1/orders/${encodeURIComponent(ewalletRejectCase.orderId)}/reject`, { token: kitchenToken, body: paidRejectBody });
  expectStatus(paidReject, 200);
  check("paid rejection returns the flat frozen transition shape", paidReject.body.orderId === ewalletRejectCase.orderId && paidReject.body.status === "Rejected" && paidReject.body.updatedAt, paidReject.body);
  const paidRejectReplay = await request("paid rejection exact replay", "POST", `/api/v1/orders/${encodeURIComponent(ewalletRejectCase.orderId)}/reject`, { token: kitchenToken, body: paidRejectBody });
  expectStatus(paidRejectReplay, 200);
  check("paid rejection replay is stable", paidRejectReplay.body.orderId === paidReject.body.orderId && paidRejectReplay.body.updatedAt === paidReject.body.updatedAt, paidRejectReplay.body);
  const paidRejectMismatch = await request("paid rejection idempotency mismatch", "POST", `/api/v1/orders/${encodeURIComponent(ewalletRejectCase.orderId)}/reject`, {
    token: kitchenToken, body: { ...paidRejectBody, reason: "Different synthetic rejection reason." }
  });
  expectStatus(paidRejectMismatch, 409);
  const rejectedEwalletStaff = await resolveStaffOrder("paid rejected E-Wallet", ewalletRejectCase.publicOrderNumber);
  check("rejected E-Wallet order leaves the kitchen queue", rejectedEwalletStaff.status === "Rejected" && rejectedEwalletStaff.paymentState === "SIMULATED", rejectedEwalletStaff);
  const queueAfterRejection = await request("read Kitchen queue after paid rejection", "GET", "/api/v1/kitchen/queue", { token: kitchenToken });
  expectStatus(queueAfterRejection, 200);
  check("rejected paid order is absent from the Kitchen queue", !queueAfterRejection.body.orders?.some((entry) => entry.orderId === ewalletRejectCase.orderId), queueAfterRejection.body);
  const statusAfterRejection = await request("public status after paid rejection", "GET", "/api/v1/status");
  expectStatus(statusAfterRejection, 200);
  check("rejected paid order is absent from public status", !statusAfterRejection.body.orders?.some((entry) => entry.publicOrderNumber === rejectedEwalletStaff.displayOrderNumber), statusAfterRejection.body);
  const rejectedEwalletAcceptance = await request("rejected paid order cannot be accepted", "PATCH", `/api/v1/orders/${encodeURIComponent(ewalletRejectCase.orderId)}`, {
    token: kitchenToken, body: { fulfillmentStatus: "preparing" }
  });
  expectStatus(rejectedEwalletAcceptance, 409);
  const rejectedEwalletCompletion = await request("rejected paid order cannot be completed", "PATCH", `/api/v1/orders/${encodeURIComponent(ewalletRejectCase.orderId)}`, {
    token: cashierToken, body: { fulfillmentStatus: "completed" }
  });
  expectStatus(rejectedEwalletCompletion, 409);
  evidence.cases.ewallet_reject = {
    sales_order: ewalletRejectCase.orderId,
    payment_attempt: rejectAttemptId,
    rejection: paidReject.body
  };

  const expiredCase = await createOrderCase("Expired E-Wallet result", "EWALLET-EXPIRED");
  const expiredAttemptPath = `/api/v1/orders/${encodeURIComponent(expiredCase.orderId)}/payment-attempts`;
  const expiredAttempt = await request("start expiring E-Wallet attempt", "POST", expiredAttemptPath, {
    token: cashierToken, body: { method: "E-Wallet", idempotencyKey: `M5-${runId}-EWALLET-EXPIRED` }
  });
  expectStatus(expiredAttempt, 201);
  const expiredAttemptId = expiredAttempt.body.attemptId;
  const expiredQr = await request("expiring E-Wallet attempt QR", "POST", `${expiredAttemptPath}/${encodeURIComponent(expiredAttemptId)}/qr`, { token: cashierToken, body: {} });
  expectStatus(expiredQr, 200);
  const expiredCapability = JSON.parse(expiredQr.body.qrPayload).capability;
  sensitive.add(expiredCapability);
  const expiryPreparation = expireDemoAttemptForValidation(expiredAttemptId);
  check("isolated expiry fixture was prepared for the matching attempt", expiryPreparation.includes(expiredAttemptId), { attemptId: expiredAttemptId });
  const expiredResult = await request(
    "expired E-Wallet result rejected",
    "POST",
    `/api/v1/demo/payment-attempts/${encodeURIComponent(expiredAttemptId)}/result`,
    { headers: { Authorization: `EWalletCapability ${expiredCapability}` }, body: {} }
  );
  expectStatus(expiredResult, 409);
  check("expired result is rejected as an attempt conflict", expiredResult.body.error?.code === "ATTEMPT_CONFLICT", expiredResult.body);
  const expiredStaff = await resolveStaffOrder("expired E-Wallet remains unpaid", expiredCase.publicOrderNumber);
  check("expired result preserves the unpaid order", expiredStaff.status === "Awaiting Payment" && expiredStaff.paymentState === "PENDING", expiredStaff);
  evidence.cases.ewallet_expired = { sales_order: expiredCase.orderId, payment_attempt: expiredAttemptId };

  const cashCase = await createOrderCase("Cash advance", "CASH");
  const cashBody = {
    order_id: cashCase.orderId,
    payment_type: "Cash",
    idempotency_key: `M5-${runId}-CASH-PAY`,
    cash_tendered: 200,
    cash_received_confirmed: true,
    reference_no: `M5-SYNTHETIC-CASH-${runId}`
  };
  const cash = await request("record synthetic Cash advance", "POST", "/api/v1/orders/pay", { token: cashierToken, body: cashBody });
  expectStatus(cash, 200);
  check("Cash advance and change are authoritative", cash.body.payment_status === "ADVANCE_CONFIRMED" && cash.body.amount === 125 && cash.body.cash_tendered === 200 && cash.body.change_due === 75 && cash.body.payment_entry, cash.body);
  const cashReplay = await request("Cash advance exact replay", "POST", "/api/v1/orders/pay", { token: cashierToken, body: cashBody });
  expectStatus(cashReplay, 200);
  check("Cash replay reuses Payment Entry", cashReplay.body.payment_entry === cash.body.payment_entry && cashReplay.body.payment_attempt === cash.body.payment_attempt, cashReplay.body);
  const cashVoid = await request("Cash-advance void fails closed", "POST", `/api/v1/orders/${encodeURIComponent(cashCase.orderId)}/void`, {
    token: cashierToken, body: { reason: "Synthetic real-advance reconciliation check.", idempotencyKey: `M5-${runId}-CASH-VOID` }
  });
  expectStatus(cashVoid, 409);
  const cashRejectBody = { reason: "Kitchen cannot prepare the paid Cash order.", idempotencyKey: `M5-${runId}-CASH-REJECT` };
  const cashReject = await request("Cash-advance Kitchen rejection", "POST", `/api/v1/orders/${encodeURIComponent(cashCase.orderId)}/reject`, {
    token: kitchenToken, body: cashRejectBody
  });
  expectStatus(cashReject, 200);
  check("Cash rejection preserves the flat transition shape", cashReject.body.orderId === cashCase.orderId && cashReject.body.status === "Rejected" && cashReject.body.updatedAt, cashReject.body);
  const cashRejectReplay = await request("Cash rejection exact replay", "POST", `/api/v1/orders/${encodeURIComponent(cashCase.orderId)}/reject`, {
    token: kitchenToken, body: cashRejectBody
  });
  expectStatus(cashRejectReplay, 200);
  check("Cash rejection replay is stable", cashRejectReplay.body.updatedAt === cashReject.body.updatedAt, cashRejectReplay.body);
  const cashStaff = await resolveStaffOrder("Cash unchanged", cashCase.publicOrderNumber);
  check("Cash rejection retains its submitted advance", cashStaff.status === "Rejected" && cashStaff.paymentState === "ADVANCE_CONFIRMED", cashStaff);
  evidence.cases.cash = { sales_order: cashCase.orderId, payment_attempt: cash.body.payment_attempt, payment_entry: cash.body.payment_entry };

  const concurrentBody = { orderType: "take-out", clientRef: `M5-${runId}-CONCURRENT`, items: [{ id: itemCode, quantity: 1 }] };
  const concurrentResults = await Promise.all([
    request("concurrent create A", "POST", "/api/v1/orders", { body: concurrentBody }),
    request("concurrent create B", "POST", "/api/v1/orders", { body: concurrentBody })
  ]);
  const concurrentSuccesses = concurrentResults.filter((result) => result.status === 201);
  check("concurrent create has one committed response and bounded lock behavior", concurrentSuccesses.length >= 1 && concurrentResults.every((result) => [201, 409].includes(result.status)) && concurrentSuccesses.every((result) => result.body.orderId === concurrentSuccesses[0].body.orderId), concurrentResults.map((result) => ({ status: result.status, body: result.body })));
  const concurrentReplay = await request("concurrent create subsequent exact replay", "POST", "/api/v1/orders", { body: concurrentBody });
  expectStatus(concurrentReplay, 201);
  check("concurrent retry resolves the same public order", concurrentReplay.body.orderId === concurrentSuccesses[0].body.orderId, concurrentReplay.body);
  const concurrentStaff = await resolveStaffOrder("concurrent", concurrentReplay.body.orderId);
  evidence.cases.concurrent = { sales_order: concurrentStaff.orderId, statuses: concurrentResults.map((result) => result.status) };

  const persistenceCase = await createOrderCase("Checklist persistence", "CHECKLIST-PERSISTENCE");
  const persistencePayment = await request("pay checklist persistence order", "POST", "/api/v1/orders/pay", {
    token: cashierToken,
    body: {
      order_id: persistenceCase.orderId,
      payment_type: "Cash",
      idempotency_key: `M5-${runId}-CHECKLIST-PERSISTENCE-PAY`,
      cash_tendered: 125,
      cash_received_confirmed: true,
      reference_no: `M5-PERSISTENCE-${runId}`
    }
  });
  expectStatus(persistencePayment, 200);
  check(
    "persistence fixture Cash advance is confirmed",
    persistencePayment.body.payment_status === "ADVANCE_CONFIRMED" && Boolean(persistencePayment.body.payment_entry),
    persistencePayment.body
  );
  const persistenceAccepted = await request(
    "accept checklist persistence order",
    "PATCH",
    `/api/v1/orders/${encodeURIComponent(persistenceCase.orderId)}`,
    { token: kitchenToken, body: { fulfillmentStatus: "preparing" } }
  );
  expectStatus(persistenceAccepted, 200);
  check(
    "persistence fixture is Preparing with a reconciled invoice and no stock issue",
    persistenceAccepted.body.order?.status === "Preparing" &&
      Boolean(persistenceAccepted.body.order?.sales_invoice) &&
      !persistenceAccepted.body.order?.stock_entry,
    persistenceAccepted.body
  );
  const persistenceChecklists = await request(
    "read persistence fixture checklist",
    "GET",
    `/api/v1/orders/${encodeURIComponent(persistenceCase.orderId)}/checklists`,
    { token: kitchenToken }
  );
  expectStatus(persistenceChecklists, 200);
  const persistenceChecklist = persistenceChecklists.body.checklists?.[0];
  check("persistence fixture has a required checklist", Boolean(persistenceChecklist?.isRequired && persistenceChecklist.id), persistenceChecklists.body);
  const persistenceChecklistPath = `/api/v1/orders/${encodeURIComponent(persistenceCase.orderId)}/checklists/${encodeURIComponent(persistenceChecklist.id)}`;
  const persistenceChecklistUpdate = await request(
    "complete persistence fixture checklist",
    "PATCH",
    persistenceChecklistPath,
    { token: kitchenToken, body: { isComplete: true } }
  );
  expectStatus(persistenceChecklistUpdate, 200);
  const persistenceQueue = await request("navigate away to Kitchen queue", "GET", "/api/v1/kitchen/queue", { token: kitchenToken });
  expectStatus(persistenceQueue, 200);
  const persistenceReadback = await request(
    "reopen persistence fixture checklist",
    "GET",
    `/api/v1/orders/${encodeURIComponent(persistenceCase.orderId)}/checklists`,
    { token: kitchenToken }
  );
  expectStatus(persistenceReadback, 200);
  check(
    "checklist remains complete after navigation and a new read",
    persistenceReadback.body.checklists?.some((entry) => entry.id === persistenceChecklist.id && entry.isComplete === true),
    persistenceReadback.body
  );
  evidence.cases.checklist_persistence = {
    sales_order: persistenceCase.orderId,
    public_order_number: persistenceCase.publicOrderNumber,
    checklist_id: persistenceChecklist.id
  };

  configureDemoPaymentFailureForValidation();
  await waitForKongBackend();
  evidence.cases.demo_payment_scenario = "failure";

  const cardFailureCase = await createOrderCase("Card simulated failure", "CARD-FAILURE");
  const cardFailureAttemptPath = `/api/v1/orders/${encodeURIComponent(cardFailureCase.orderId)}/payment-attempts`;
  const cardFailureAttempt = await request("start simulated Card failure attempt", "POST", cardFailureAttemptPath, {
    token: cashierToken,
    body: { method: "Card", idempotencyKey: `M5-${runId}-CARD-FAILURE` }
  });
  expectStatus(cardFailureAttempt, 201);
  const cardFailureAttemptId = cardFailureAttempt.body.attemptId;
  const cardFailurePath = `${cardFailureAttemptPath}/${encodeURIComponent(cardFailureAttemptId)}/simulate-card`;
  const cardFailure = await request("resolve server-selected Card failure", "POST", cardFailurePath, {
    token: cashierToken,
    body: {}
  });
  expectStatus(cardFailure, 200);
  check(
    "Card failure remains simulated and does not become successful",
    cardFailure.body.state === "FAILED" && cardFailure.body.is_simulated === true,
    cardFailure.body
  );
  const cardFailureReplay = await request("exact Card failure replay", "POST", cardFailurePath, {
    token: cashierToken,
    body: {}
  });
  expectStatus(cardFailureReplay, 200);
  check(
    "Card failure replay is stable",
    cardFailureReplay.body.attemptId === cardFailureAttemptId &&
      cardFailureReplay.body.state === "FAILED" &&
      cardFailureReplay.body.is_simulated === true,
    cardFailureReplay.body
  );
  const cardFailureStaff = await resolveStaffOrder("failed Card remains unpaid", cardFailureCase.publicOrderNumber);
  check(
    "failed Card leaves the order awaiting payment",
    cardFailureStaff.status === "Awaiting Payment" && cardFailureStaff.paymentState === "PENDING",
    cardFailureStaff
  );

  const ewalletFailureCase = await createOrderCase("E-Wallet simulated failure", "EWALLET-FAILURE");
  const ewalletFailureAttemptPath = `/api/v1/orders/${encodeURIComponent(ewalletFailureCase.orderId)}/payment-attempts`;
  const ewalletFailureAttempt = await request("start simulated E-Wallet failure attempt", "POST", ewalletFailureAttemptPath, {
    token: cashierToken,
    body: { method: "E-Wallet", idempotencyKey: `M5-${runId}-EWALLET-FAILURE` }
  });
  expectStatus(ewalletFailureAttempt, 201);
  const ewalletFailureAttemptId = ewalletFailureAttempt.body.attemptId;
  const ewalletFailureQr = await request(
    "E-Wallet failure attempt-bound QR",
    "POST",
    `${ewalletFailureAttemptPath}/${encodeURIComponent(ewalletFailureAttemptId)}/qr`,
    { token: cashierToken, body: {} }
  );
  expectStatus(ewalletFailureQr, 200);
  const ewalletFailurePayload = JSON.parse(ewalletFailureQr.body.qrPayload);
  check(
    "E-Wallet failure capability is bound to the exact attempt",
    ewalletFailurePayload.attemptId === ewalletFailureAttemptId &&
      /^[a-f0-9]{64}$/.test(ewalletFailurePayload.capability),
    { attemptId: ewalletFailurePayload.attemptId }
  );
  sensitive.add(ewalletFailurePayload.capability);
  const ewalletFailurePath = `/api/v1/demo/payment-attempts/${encodeURIComponent(ewalletFailureAttemptId)}/result`;
  const ewalletFailure = await request("resolve server-selected E-Wallet failure", "POST", ewalletFailurePath, {
    headers: { Authorization: `EWalletCapability ${ewalletFailurePayload.capability}` },
    body: {}
  });
  expectStatus(ewalletFailure, 200);
  check(
    "E-Wallet failure remains simulated and does not become successful",
    ewalletFailure.body.state === "FAILED" && ewalletFailure.body.is_simulated === true,
    ewalletFailure.body
  );
  const ewalletFailureReplay = await request("exact E-Wallet failure replay", "POST", ewalletFailurePath, {
    headers: { Authorization: `EWalletCapability ${ewalletFailurePayload.capability}` },
    body: {}
  });
  expectStatus(ewalletFailureReplay, 200);
  check(
    "E-Wallet failure replay is stable",
    ewalletFailureReplay.body.attemptId === ewalletFailureAttemptId &&
      ewalletFailureReplay.body.state === "FAILED" &&
      ewalletFailureReplay.body.is_simulated === true,
    ewalletFailureReplay.body
  );
  const ewalletFailureStaff = await resolveStaffOrder("failed E-Wallet remains unpaid", ewalletFailureCase.publicOrderNumber);
  check(
    "failed E-Wallet leaves the order awaiting payment",
    ewalletFailureStaff.status === "Awaiting Payment" && ewalletFailureStaff.paymentState === "PENDING",
    ewalletFailureStaff
  );
  evidence.cases.payment_failures = {
    card: { sales_order: cardFailureCase.orderId, payment_attempt: cardFailureAttemptId },
    ewallet: { sales_order: ewalletFailureCase.orderId, payment_attempt: ewalletFailureAttemptId }
  };

  const queryRow = query.body.orders[0];
  const approvedQueryKeys = [
    "createdAt",
    "currency",
    "orderId",
    "orderType",
    "paymentState",
    "publicOrderNumber",
    "status",
    "total"
  ];
  checkContract(
    "order query uses only the approved projection",
    Object.keys(queryRow).sort().join(",") === approvedQueryKeys.join(","),
    Object.keys(queryRow)
  );
  checkContract(
    "order query values use the approved JSON types",
    typeof queryRow.orderId === "string" &&
      typeof queryRow.publicOrderNumber === "string" &&
      typeof queryRow.status === "string" &&
      typeof queryRow.orderType === "string" &&
      typeof queryRow.createdAt === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(queryRow.createdAt) &&
      typeof queryRow.total === "number" &&
      typeof queryRow.currency === "string" &&
      typeof queryRow.paymentState === "string",
    queryRow
  );
  checkContract(
    "order query pagination envelope is valid",
    Array.isArray(query.body.orders) &&
      (query.body.nextCursor === null || typeof query.body.nextCursor === "string")
  );

  const createdAt = queryRow.createdAt;
  const beforeCreatedAt = new Date(Date.parse(createdAt) - 1000).toISOString();
  const afterCreatedAt = new Date(Date.parse(createdAt) + 1000).toISOString();
  const createdFromInclusive = await request(
    "order query inclusive createdFrom",
    "GET",
    `/api/v1/orders?publicOrderNumber=${encodeURIComponent(publicOrderNumber)}&createdFrom=${encodeURIComponent(createdAt)}&createdTo=${encodeURIComponent(afterCreatedAt)}`,
    { token: cashierToken }
  );
  checkContract(
    "createdFrom is inclusive",
    createdFromInclusive.status === 200 &&
      createdFromInclusive.body.orders?.some((entry) => entry.orderId === orderId),
    createdFromInclusive.body
  );
  const createdToExclusive = await request(
    "order query exclusive createdTo",
    "GET",
    `/api/v1/orders?publicOrderNumber=${encodeURIComponent(publicOrderNumber)}&createdFrom=${encodeURIComponent(beforeCreatedAt)}&createdTo=${encodeURIComponent(createdAt)}`,
    { token: cashierToken }
  );
  checkContract(
    "createdTo is exclusive",
    createdToExclusive.status === 200 &&
      !createdToExclusive.body.orders?.some((entry) => entry.orderId === orderId),
    createdToExclusive.body
  );

  const minuteOnlyTimestamp = await request(
    "order query rejects non-RFC3339 minute-only timestamp",
    "GET",
    "/api/v1/orders?createdFrom=2026-12-13T20%3A00Z",
    { token: cashierToken }
  );
  checkContract(
    "minute-only timestamp returns shared 422 validation error",
    minuteOnlyTimestamp.status === 422 &&
      minuteOnlyTimestamp.body?.error?.code === "INVALID_REQUEST" &&
      Object.keys(minuteOnlyTimestamp.body.error).sort().join(",") === "code,message",
    minuteOnlyTimestamp.body
  );

  const invalidStatusQuery = await request(
    "order query rejects unknown status",
    "GET",
    "/api/v1/orders?status=not-a-valid-status",
    { token: cashierToken }
  );
  checkContract(
    "invalid query status uses shared validation code without details",
    invalidStatusQuery.status === 422 &&
      invalidStatusQuery.body?.error?.code === "INVALID_REQUEST" &&
      Object.keys(invalidStatusQuery.body.error).sort().join(",") === "code,message" &&
      !JSON.stringify(invalidStatusQuery.body).includes("not-a-valid-status"),
    invalidStatusQuery.body
  );

  const firstOrderPage = await request(
    "order query first cursor page",
    "GET",
    "/api/v1/orders?limit=1",
    { token: cashierToken }
  );
  const orderCursor = firstOrderPage.body?.nextCursor;
  checkContract(
    "order query produces a cursor when more rows exist",
    firstOrderPage.status === 200 &&
      firstOrderPage.body.orders?.length === 1 &&
      typeof orderCursor === "string" &&
      orderCursor.length <= 512,
    firstOrderPage.body
  );
  if (typeof orderCursor === "string") {
    const nextOrderPage = await request(
      "order query continues with same filter set",
      "GET",
      `/api/v1/orders?limit=1&cursor=${encodeURIComponent(orderCursor)}`,
      { token: cashierToken }
    );
    checkContract(
      "order query cursor advances without repeating the prior row",
      nextOrderPage.status === 200 &&
        nextOrderPage.body.orders?.length === 1 &&
        nextOrderPage.body.orders[0].orderId !== firstOrderPage.body.orders[0].orderId,
      nextOrderPage.body
    );
    const mismatchedOrderCursor = await request(
      "order query rejects cursor reused with different filters",
      "GET",
      `/api/v1/orders?status=Completed&limit=1&cursor=${encodeURIComponent(orderCursor)}`,
      { token: cashierToken }
    );
    checkContract(
      "order query rejects a filter-mismatched cursor",
      mismatchedOrderCursor.status === 422 &&
        mismatchedOrderCursor.body?.error?.code === "INVALID_REQUEST",
      mismatchedOrderCursor.body
    );
  }

  checkContract(
    "status-history response has the approved wrapper and event types",
    Array.isArray(history.body.events) &&
      (history.body.nextCursor === null || typeof history.body.nextCursor === "string") &&
      history.body.events.every((event) =>
        Object.keys(event).sort().join(",") === "eventId,occurredAt,status" &&
        typeof event.eventId === "string" &&
        typeof event.status === "string" &&
        typeof event.occurredAt === "string" &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(event.occurredAt)
      ),
    history.body
  );
  const firstHistoryPage = await request(
    "status history first cursor page",
    "GET",
    `/api/v1/orders/${encodeURIComponent(orderId)}/status-history?limit=1`,
    { token: cashierToken }
  );
  const historyCursor = firstHistoryPage.body?.nextCursor;
  checkContract(
    "status history provides a next cursor when more events exist",
    firstHistoryPage.status === 200 &&
      firstHistoryPage.body.events?.length === 1 &&
      typeof historyCursor === "string" &&
      historyCursor.length <= 512,
    firstHistoryPage.body
  );
  if (typeof historyCursor === "string") {
    const nextHistoryPage = await request(
      "status history continues with same order",
      "GET",
      `/api/v1/orders/${encodeURIComponent(orderId)}/status-history?limit=1&cursor=${encodeURIComponent(historyCursor)}`,
      { token: cashierToken }
    );
    checkContract(
      "status history cursor advances without repeating an event",
      nextHistoryPage.status === 200 &&
        nextHistoryPage.body.events?.length === 1 &&
        nextHistoryPage.body.events[0].eventId !== firstHistoryPage.body.events[0].eventId,
      nextHistoryPage.body
    );
    const mismatchedHistoryCursor = await request(
      "status history rejects cursor reused for another order",
      "GET",
      `/api/v1/orders/${encodeURIComponent(modifiedCase.orderId)}/status-history?cursor=${encodeURIComponent(historyCursor)}`,
      { token: cashierToken }
    );
    checkContract(
      "status history rejects an order-mismatched cursor",
      mismatchedHistoryCursor.status === 422 &&
        mismatchedHistoryCursor.body?.error?.code === "INVALID_REQUEST",
      mismatchedHistoryCursor.body
    );
  }

  const receiptItemsValid = Array.isArray(receipt.body.items) &&
    receipt.body.items.every((item) =>
      typeof item.itemCode === "string" &&
      typeof item.itemName === "string" &&
      typeof item.quantity === "number" &&
      typeof item.unitPrice === "number" &&
      typeof item.lineTotal === "number"
    );
  const receiptTendersValid = Array.isArray(receipt.body.tenders) &&
    receipt.body.tenders.every((tender) =>
      typeof tender.method === "string" &&
      typeof tender.amount === "number"
    );
  checkContract(
    "receipt fields use the approved types and optional semantics",
    typeof receipt.body.orderId === "string" &&
      typeof receipt.body.publicOrderNumber === "string" &&
      typeof receipt.body.invoiceNumber === "string" &&
      typeof receipt.body.issuedAt === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(receipt.body.issuedAt) &&
      typeof receipt.body.currency === "string" &&
      receiptItemsValid &&
      typeof receipt.body.totals?.subtotal === "number" &&
      typeof receipt.body.totals?.tax === "number" &&
      typeof receipt.body.totals?.total === "number" &&
      receiptTendersValid &&
      typeof receipt.body.is_simulated === "boolean" &&
      (receipt.body.change === undefined ||
        (receipt.body.tenders[0]?.method === "Cash" && receipt.body.change > 0)) &&
      (receipt.body.is_simulated
        ? receipt.body.simulationLabel === "SIMULATED — NOT PROVIDER SETTLED"
        : receipt.body.simulationLabel === undefined),
    receipt.body
  );

  const refreshed = await request("refresh Cashier session", "POST", "/api/v1/auth/refresh", { token: cashierToken, body: {} });
  expectStatus(refreshed, 200);
  cashierToken = refreshed.body.token;
  sensitive.add(cashierToken);
  const logout = await request("Cashier logout", "POST", "/api/v1/auth/logout", { token: cashierToken, body: {} });
  expectStatus(logout, 200);
  const afterLogout = await request("logged-out Cashier session rejected", "GET", "/api/v1/orders", { token: cashierToken });
  expectStatus(afterLogout, 401);
  const kitchenLogout = await request("Kitchen logout", "POST", "/api/v1/auth/logout", { token: kitchenToken, body: {} });
  expectStatus(kitchenLogout, 200);
  const kitchenAfterLogout = await request("logged-out Kitchen session rejected", "GET", "/api/v1/kitchen/queue", { token: kitchenToken });
  expectStatus(kitchenAfterLogout, 401);
  if (contractFailures.length) {
    throw new Error(`Approved read-contract mismatches: ${contractFailures.join("; ")}`);
  }

} catch (error) {
  evidence.failure = {
    message: error.message,
    cause: error.cause ? {
      code: error.cause.code || null,
      message: error.cause.message || String(error.cause),
      address: error.cause.address || null,
      port: error.cause.port || null
    } : null,
    stack: error.stack
  };
  process.exitCode = 1;
} finally {
  evidence.finished_at = new Date().toISOString();
  evidence.summary = {
    http_steps: evidence.steps.length,
    assertions: evidence.assertions.length,
    passed: evidence.assertions.filter((entry) => entry.passed).length,
    failed: evidence.assertions.filter((entry) => !entry.passed).length,
    cashier_session_cleaned_up: evidence.steps.some((entry) => entry.name === "Cashier logout" && entry.status === 200),
    kitchen_session_cleaned_up: evidence.steps.some((entry) => entry.name === "Kitchen logout" && entry.status === 200)
  };
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ output: outputPath, summary: evidence.summary, failure: evidence.failure?.message || null }, null, 2));
}
