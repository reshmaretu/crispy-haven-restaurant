import assert from "node:assert/strict";
import test from "node:test";

// Import pure state-machine functions from orderAttempt.js (no external deps)
import {
  STATUS, attemptReducer, initialAttempt, newClientRef, restoreAttempt, serializeAttempt
} from "../src/lib/orderAttempt.js";

// Import adapter functions from api.js (now importable thanks to config.js null-safety)
import {
  ApiError, validateCart, Orders, flushPending, getPendingOrders, getPendingCount,
  getRejectedOrders, getRejectedCount, setOnline, isOnline, Menu, FALLBACK_MENU
} from "../src/lib/api.js";

// ----- Mock browser globals -----
const mockLocalStorage = {
  _store: {},
  getItem(key) { return this._store[key] || null; },
  setItem(key, value) { this._store[key] = String(value); },
  removeItem(key) { delete this._store[key]; },
  clear() { this._store = {}; }
};

let fetchCalls = [];
const mockFetch = async (url, options = {}) => {
  fetchCalls.push({ url, options });
  return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
};

// Set mocks before any Orders.create / flushPending call
globalThis.fetch = mockFetch;
globalThis.localStorage = mockLocalStorage;
globalThis.window = { location: { origin: "http://localhost" }, addEventListener: () => {} };

// ----- Helpers -----
function resetMocks() {
  fetchCalls = [];
  mockLocalStorage._store = {};
  setOnline(true);
}

test.beforeEach(resetMocks);

// =====================================================================
// Task 2 Ã¢â‚¬â€ Duplicate prevention: clientRef generation & persistence
// =====================================================================

test("newClientRef generates unique IDs with kiosk- prefix", () => {
  const a = newClientRef();
  const b = newClientRef();
  assert.ok(a.startsWith("kiosk-"));
  assert.ok(b.startsWith("kiosk-"));
  assert.notEqual(a, b);
});

test("newClientRef uses provided crypto.randomUUID when available", () => {
  const fixed = "fixed-uuid-123";
  const result = newClientRef({ randomUUID: () => fixed });
  assert.equal(result, `kiosk-${fixed}`);
});

test("attemptReducer SUBMIT sets clientRef and status SUBMITTING", () => {
  const result = attemptReducer(initialAttempt(), {
    type: "SUBMIT", clientRef: "kiosk-abc", orderType: "dine-in",
    tableNumber: null, lines: [{ id: "chicken-burger", quantity: 1 }]
  });
  assert.equal(result.status, STATUS.SUBMITTING);
  assert.equal(result.clientRef, "kiosk-abc");
  assert.equal(result.lines.length, 1);
});

test("attemptReducer UNKNOWN retry reuses same clientRef and lines", () => {
  const cur = {
    ...initialAttempt(),
    status: STATUS.UNKNOWN,
    clientRef: "kiosk-retry-ref",
    orderType: "take-out",
    lines: [{ id: "nachos", quantity: 2 }],
    error: "We couldn't confirm your order."
  };
  const result = attemptReducer(cur, { type: "SUBMIT", clientRef: "kiosk-other", orderType: "dine-in", tableNumber: null, lines: [] });
  assert.equal(result.status, STATUS.SUBMITTING);
  assert.equal(result.clientRef, "kiosk-retry-ref"); // same ref reused
  assert.equal(result.orderType, "take-out"); // same order type
  assert.equal(result.lines.length, 1); // same lines preserved (1 item)
});

test("serializeAttempt stores SUBMITTING/UNKNOWN/CONFIRMED states", () => {
  assert.equal(serializeAttempt(initialAttempt()), null);
  assert.equal(serializeAttempt({ ...initialAttempt(), status: STATUS.IDLE }), null);
  assert.ok(serializeAttempt({ ...initialAttempt(), status: STATUS.SUBMITTING }));
  assert.ok(serializeAttempt({ ...initialAttempt(), status: STATUS.UNKNOWN }));
  assert.ok(serializeAttempt({ ...initialAttempt(), status: STATUS.CONFIRMED, order: { orderId: "1" } }));
});

test("restoreAttempt restores CONFIRMED with orderId", () => {
  const restored = restoreAttempt(JSON.stringify({ ...initialAttempt(), status: STATUS.CONFIRMED, order: { orderId: "ord-1" } }));
  assert.equal(restored.status, STATUS.CONFIRMED);
  assert.equal(restored.order.orderId, "ord-1");
});

test("restoreAttempt converts SUBMITTING to UNKNOWN after reload", () => {
  const restored = restoreAttempt(JSON.stringify({ ...initialAttempt(), status: STATUS.SUBMITTING, clientRef: "kiosk-x", lines: [{ id: "a", quantity: 1 }] }));
  assert.equal(restored.status, STATUS.UNKNOWN);
  assert.equal(restored.clientRef, "kiosk-x");
});

test("restoreAttempt converts UNKNOWN to UNKNOWN after reload", () => {
  const restored = restoreAttempt(JSON.stringify({ ...initialAttempt(), status: STATUS.UNKNOWN, clientRef: "kiosk-y", lines: [{ id: "b", quantity: 1 }] }));
  assert.equal(restored.status, STATUS.UNKNOWN);
  assert.equal(restored.clientRef, "kiosk-y");
});

test("restoreAttempt returns initialAttempt for IDLE status", () => {
  const restored = restoreAttempt(JSON.stringify({ ...initialAttempt(), status: STATUS.IDLE }));
  assert.equal(restored.status, STATUS.IDLE);
  assert.equal(restored.clientRef, null);
});

// =====================================================================
// Task 1 Ã¢â‚¬â€ Offline queue: Orders.create when offline persists to localStorage
// =====================================================================

test("Orders.create queues order locally when offline", async () => {
  setOnline(false);
  const result = await Orders.create({
    orderType: "dine-in",
    clientRef: "kiosk-test-1",
    items: [{ id: "chicken-burger", quantity: 2 }]
  });
  assert.equal(result.status, "queued");
  assert.ok(result.orderId.startsWith("local-"));
  const pending = getPendingOrders();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].clientRef, "kiosk-test-1");
  assert.equal(pending[0].orderType, "dine-in");
  assert.equal(pending[0].items.length, 1);
  assert.equal(pending[0].items[0].id, "chicken-burger");
  assert.equal(pending[0].items[0].quantity, 2);
  assert.equal(pending[0].status, "queued");
});

test("Orders.create submits to Kong when online", async () => {
  setOnline(true);
  assert.equal(isOnline(), true, "online should be true before create");
  let capturedBody = null;
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    capturedBody = options.body;
    return new Response(JSON.stringify({ orderId: "srv-999" }), { status: 200 });
  };
  const result = await Orders.create({
    orderType: "take-out",
    clientRef: "kiosk-test-2",
    items: [{ id: "iced-tea", quantity: 1 }]
  }, undefined);
  assert.equal(result.orderId, "srv-999");
  assert.equal(fetchCalls.length, 1);
  const body = JSON.parse(capturedBody);
  assert.equal(body.clientRef, "kiosk-test-2");
  assert.equal(body.orderType, "take-out");
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].id, "iced-tea");
  assert.equal(body.items[0].quantity, 1);
});

test("Orders.create surfaces the message from a structured API error envelope", async () => {
  setOnline(true);
  globalThis.fetch = async () =>
    new Response(JSON.stringify({
      error: {
        code: "INSUFFICIENT_STOCK",
        message: "Insufficient stock for Beef Steak."
      }
    }), { status: 409 });

  await assert.rejects(
    Orders.create({
      orderType: "dine-in",
      clientRef: "kiosk-error-message-test",
      items: [{ id: "beef-steak", quantity: 1 }]
    }),
    (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, "INSUFFICIENT_STOCK");
      assert.equal(error.message, "Insufficient stock for Beef Steak.");
      return true;
    }
  );
});

// =====================================================================
// Task 1 Ã¢â‚¬â€ flushPending replay behavior
// =====================================================================

test("Orders.create submits same clientRef on retry (idempotency)", async () => {
  setOnline(true);
  let capturedBodies = [];
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    capturedBodies.push(options.body);
    return new Response(JSON.stringify({ orderId: "srv-777" }), { status: 200 });
  };

  const result1 = await Orders.create({
    orderType: "take-out",
    clientRef: "kiosk-test-7",
    items: [{ id: "iced-tea", quantity: 1 }]
  }, undefined);

  const result2 = await Orders.create({
    orderType: "take-out",
    clientRef: "kiosk-test-7",
    items: [{ id: "iced-tea", quantity: 1 }]
  }, undefined);

  assert.equal(result1.orderId, "srv-777");
  assert.equal(result2.orderId, "srv-777");
  assert.equal(fetchCalls.length, 2);

  const body1 = JSON.parse(capturedBodies[0]);
  const body2 = JSON.parse(capturedBodies[1]);
  assert.equal(body1.clientRef, "kiosk-test-7");
  assert.equal(body2.clientRef, "kiosk-test-7");
  assert.equal(body1.orderType, "take-out");
  assert.equal(body2.orderType, "take-out");
});

test("flushPending replays queued orders and removes them on success", async () => {
  mockLocalStorage._store["crispy-haven-kiosk:pending-orders"] = JSON.stringify([
    {
      id: "local-1",
      clientRef: "kiosk-replay-1",
      orderType: "dine-in",
      tableNumber: null,
      items: [{ id: "chicken-burger", quantity: 1 }],
      createdAt: Date.now(),
      status: "queued"
    }
  ]);

  let replayed = false;
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    if (String(url).includes("/orders")) {
      replayed = true;
      const body = JSON.parse(options.body);
      assert.equal(body.clientRef, "kiosk-replay-1");
      return new Response(JSON.stringify({ orderId: "srv-replay-1" }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
  };

  const count = await flushPending();
  assert.equal(count, 1);
  assert.equal(replayed, true);
  assert.equal(getPendingOrders().length, 0); // removed from pending after success
});

test("flushPending preserves order in pending on temporary failure (5xx)", async () => {
  mockLocalStorage._store["crispy-haven-kiosk:pending-orders"] = JSON.stringify([
    {
      id: "local-2",
      clientRef: "kiosk-replay-2",
      orderType: "take-out",
      tableNumber: null,
      items: [{ id: "nachos", quantity: 1 }],
      createdAt: Date.now(),
      status: "queued"
    }
  ]);

  globalThis.fetch = async () => {
    return new Response(JSON.stringify({ error: "Server error" }), { status: 500 });
  };

  const count = await flushPending();
  assert.equal(count, 0); // none successfully replayed
  assert.equal(getPendingOrders().length, 1); // still in pending
  assert.equal(getPendingOrders()[0].status, "queued");
});

test("flushPending moves permanently rejected order (4xx) to rejected list", async () => {
  mockLocalStorage._store["crispy-haven-kiosk:pending-orders"] = JSON.stringify([
    {
      id: "local-3",
      clientRef: "kiosk-replay-3",
      orderType: "dine-in",
      tableNumber: null,
      items: [{ id: "iced-tea", quantity: 2 }],
      createdAt: Date.now(),
      status: "queued"
    }
  ]);

  globalThis.fetch = async () => {
    return new Response(JSON.stringify({ error: "Invalid item in order" }), { status: 400 });
  };

  const count = await flushPending();
  assert.equal(count, 0);
  assert.equal(getPendingOrders().length, 0); // removed from pending
  const rejected = getRejectedOrders();
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].status, "rejected");
  assert.equal(rejected[0].clientRef, "kiosk-replay-3");
  assert.equal(rejected[0].rejectionCode, 400);
});

test("flushPending with empty pending returns 0", async () => {
  const count = await flushPending();
  assert.equal(count, 0);
});

test("flushPending does not endlessly retry temporary failures", async () => {
  // Same order fails twice with 5xx Ã¢â‚¬â€ should remain in pending both times
  mockLocalStorage._store["crispy-haven-kiosk:pending-orders"] = JSON.stringify([
    {
      id: "local-4",
      clientRef: "kiosk-retry-4",
      orderType: "take-out",
      tableNumber: null,
      items: [{ id: "rice-porkchop", quantity: 1 }],
      createdAt: Date.now(),
      status: "queued"
    }
  ]);

  let failCount = 0;
  globalThis.fetch = async () => {
    failCount++;
    return new Response(JSON.stringify({ error: "Server error" }), { status: 500 });
  };

  // First replay attempt
  await flushPending();
  assert.equal(failCount, 1);
  assert.equal(getPendingOrders().length, 1); // still pending

  // Second replay attempt (simulating another online event)
  await flushPending();
  assert.equal(failCount, 2);
  assert.equal(getPendingOrders().length, 1); // still pending, not endlessly retried within a single flush
});

// =====================================================================
// Task 2 Ã¢â‚¬â€ Duplicate prevention: clientRef uniqueness
// =====================================================================

test("newClientRef generates distinct references for separate orders", () => {
  const refs = new Set();
  for (let i = 0; i < 100; i++) {
    refs.add(newClientRef());
  }
  assert.equal(refs.size, 100, "All clientRefs should be unique");
});

test("same logical order retains same clientRef across retries via attemptReducer", () => {
  const initial = {
    ...initialAttempt(),
    status: STATUS.UNKNOWN,
    clientRef: "kiosk-dup-ref",
    orderType: "dine-in",
    lines: [{ id: "chicken-burger", quantity: 1 }]
  };
  const retry1 = attemptReducer(initial, { type: "SUBMIT", clientRef: "other-ref", orderType: "dine-in", tableNumber: null, lines: [] });
  const retry2 = attemptReducer(retry1, { type: "SUBMIT", clientRef: "other-ref", orderType: "dine-in", tableNumber: null, lines: [] });
  assert.equal(retry1.clientRef, "kiosk-dup-ref");
  assert.equal(retry2.clientRef, "kiosk-dup-ref");
});

test("different clientRefs remain distinct across separate order attempts", () => {
  const refA = newClientRef();
  const refB = newClientRef();
  assert.notEqual(refA, refB);

  const attemptA = attemptReducer(initialAttempt(), { type: "SUBMIT", clientRef: refA, orderType: "dine-in", tableNumber: null, lines: [{ id: "nachos", quantity: 1 }] });
  const attemptB = attemptReducer(initialAttempt(), { type: "SUBMIT", clientRef: refB, orderType: "take-out", tableNumber: null, lines: [{ id: "iced-tea", quantity: 2 }] });
  assert.notEqual(attemptA.clientRef, attemptB.clientRef);
  assert.notEqual(attemptA.lines[0].id, attemptB.lines[0].id);
});

// =====================================================================
// Menu.list â€” fallback behavior regression tests
// =====================================================================

test("Menu.list returns the live menu unchanged on success", async () => {
  const liveMenu = {
    categories: [{ id: "burgers", label: "Burgers" }],
    menu: [{ id: "beef-burger", name: "Classic Beef Burger", price: 149 }]
  };

  globalThis.fetch = async () =>
    new Response(JSON.stringify(liveMenu), { status: 200 });

  const result = await Menu.list();

  assert.deepEqual(result, liveMenu);
});

test("Menu.list returns FALLBACK_MENU on an HTTP error (current behavior)", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "Server error" }), { status: 500 });

  const result = await Menu.list();

  assert.strictEqual(result, FALLBACK_MENU);
});

test("Menu.list propagates an aborted request instead of returning fallback data", async () => {
  const error = new Error("Request aborted");
  error.name = "AbortError";

  globalThis.fetch = async () => {
    throw error;
  };

  await assert.rejects(Menu.list(), (err) => err === error);
});

test("Menu.list returns FALLBACK_MENU when the network is unreachable", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };

  const result = await Menu.list();

  assert.strictEqual(result, FALLBACK_MENU);
});
