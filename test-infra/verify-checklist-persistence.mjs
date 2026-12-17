import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const origin = process.env.M5_KONG_ORIGIN;
const outputPath = process.env.M5_PERSISTENCE_EVIDENCE;
const publicOrderNumber = process.env.M5_PERSISTENCE_PUBLIC_ORDER_NUMBER;
const salesOrder = process.env.M5_PERSISTENCE_ORDER_ID;
const checklistId = process.env.M5_PERSISTENCE_CHECKLIST_ID;
const credentials = {
  cashier: { username: process.env.M5_CASHIER_USER, password: process.env.M5_CASHIER_PASSWORD },
  kitchen: { username: process.env.M5_KITCHEN_USER, password: process.env.M5_KITCHEN_PASSWORD }
};
const sensitive = new Set(Object.values(credentials).map((value) => value.password));
const evidence = {
  started_at: new Date().toISOString(),
  topology: "Fresh staff sessions after Redis and backend restarts; requests through Kong",
  steps: [],
  assertions: [],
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
      return [key, sanitize(child)];
    }));
  }
  return value;
}

function check(name, passed, details = null) {
  evidence.assertions.push({ name, passed: Boolean(passed), details: sanitize(details) });
  if (!passed) throw new Error(`Assertion failed: ${name}`);
}

async function request(name, method, path, { token, body } = {}) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${origin}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let responseBody = null;
  try {
    responseBody = text ? JSON.parse(text) : null;
  } catch {
    responseBody = { raw: text };
  }
  evidence.steps.push({
    name,
    method,
    path,
    status: response.status,
    response_body: sanitize(responseBody)
  });
  return { status: response.status, body: responseBody };
}

async function login(role) {
  const result = await request(`${role} fresh login after service restart`, "POST", "/api/v1/auth/login", {
    body: credentials[role]
  });
  check(`${role} login succeeds after reconnection`, result.status === 200, result.body);
  check(`${role} identity is unchanged`, result.body.user?.username === credentials[role].username, result.body.user);
  return result.body.token;
}

async function main() {
  for (const [name, value] of Object.entries({
    M5_KONG_ORIGIN: origin,
    M5_PERSISTENCE_EVIDENCE: outputPath,
    M5_PERSISTENCE_PUBLIC_ORDER_NUMBER: publicOrderNumber,
    M5_PERSISTENCE_ORDER_ID: salesOrder,
    M5_PERSISTENCE_CHECKLIST_ID: checklistId,
    M5_CASHIER_USER: credentials.cashier.username,
    M5_CASHIER_PASSWORD: credentials.cashier.password,
    M5_KITCHEN_USER: credentials.kitchen.username,
    M5_KITCHEN_PASSWORD: credentials.kitchen.password
  })) {
    if (!value) throw new Error(`Missing isolated test setting: ${name}`);
  }

  const cashierToken = await login("cashier");
  const kitchenToken = await login("kitchen");
  const orderQuery = await request(
    "Cashier reopens persisted order",
    "GET",
    `/api/v1/orders?publicOrderNumber=${encodeURIComponent(publicOrderNumber)}`,
    { token: cashierToken }
  );
  check(
    "persisted order remains a single Preparing cash-paid order",
    orderQuery.status === 200 &&
      orderQuery.body.orders?.length === 1 &&
      orderQuery.body.orders[0].orderId === salesOrder &&
      orderQuery.body.orders[0].status === "Preparing" &&
      orderQuery.body.orders[0].paymentState === "PAID",
    orderQuery.body
  );

  const checklistPath = `/api/v1/orders/${encodeURIComponent(salesOrder)}/checklists`;
  const firstChecklistRead = await request(
    "Kitchen reopens persisted checklist",
    "GET",
    checklistPath,
    { token: kitchenToken }
  );
  check(
    "completed checklist survives Redis and backend restart",
    firstChecklistRead.status === 200 &&
      firstChecklistRead.body.checklists?.some(
        (entry) => entry.id === checklistId && entry.isComplete === true
      ),
    firstChecklistRead.body
  );

  const queue = await request("Kitchen navigates to queue after reconnecting", "GET", "/api/v1/kitchen/queue", {
    token: kitchenToken
  });
  check(
    "persisted Preparing order remains visible in Kitchen queue",
    queue.status === 200 &&
      queue.body.orders?.some((entry) => entry.orderId === salesOrder && entry.status === "Preparing"),
    queue.body
  );

  const reopenedChecklist = await request(
    "Kitchen returns to persisted checklist",
    "GET",
    checklistPath,
    { token: kitchenToken }
  );
  check(
    "checklist remains complete after queue navigation",
    reopenedChecklist.status === 200 &&
      reopenedChecklist.body.checklists?.some(
        (entry) => entry.id === checklistId && entry.isComplete === true
      ),
    reopenedChecklist.body
  );

  const cashierLogout = await request("Cashier session cleanup", "POST", "/api/v1/auth/logout", {
    token: cashierToken,
    body: {}
  });
  check("Cashier session cleanup succeeds", cashierLogout.status === 200, cashierLogout.body);
  const kitchenLogout = await request("Kitchen session cleanup", "POST", "/api/v1/auth/logout", {
    token: kitchenToken,
    body: {}
  });
  check("Kitchen session cleanup succeeds", kitchenLogout.status === 200, kitchenLogout.body);
}

main()
  .catch((error) => {
    evidence.failure = { message: sanitize(error.message), stack: sanitize(error.stack) };
    process.exitCode = 1;
  })
  .finally(() => {
    evidence.finished_at = new Date().toISOString();
    evidence.summary = {
      steps: evidence.steps.length,
      assertions: evidence.assertions.length,
      passed: evidence.assertions.filter((entry) => entry.passed).length,
      failed: evidence.assertions.filter((entry) => !entry.passed).length
    };
    mkdirSync(dirname(outputPath || "."), { recursive: true });
    writeFileSync(outputPath || "checklist-persistence-evidence.json", `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
    console.log(JSON.stringify({ output: outputPath, summary: evidence.summary, failure: evidence.failure?.message || null }, null, 2));
  });
