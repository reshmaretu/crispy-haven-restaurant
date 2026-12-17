import { API_BASE } from "./config.js";

// ---------------------------------------------------------------------------
// Kong API service client with offline fallback.
// All calls are relative to API_BASE (/api/v1), which the Vite dev server
// proxies to http://localhost:8003 (Kong CE). The kiosk never calls the
// adapter or ERPNext directly and never holds staff credentials.
//
// Offline behaviour:
//   • When Kong is unreachable, the kiosk falls back to a static menu so it
//     never shows a blank screen.
//   • Orders placed while offline are queued in localStorage and replayed
//     to Kong automatically once connectivity returns.
// ---------------------------------------------------------------------------
export class ApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.name = "ApiError";
    this.status = status; // 0 = gateway unreachable / network failure
    this.data = data || {};
  }
}

function baseUrl() {
  if (API_BASE.startsWith("http")) return API_BASE;
  return window.location.origin + API_BASE;
}

// ----- online / offline state ---------------------------------------------
let online = navigator.onLine !== false;
const listeners = new Set();

export function isOnline() {
  return online;
}

function setOnline(next) {
  if (next === online) return;
  online = next;
  listeners.forEach((fn) => fn(next));
}

export function onOnlineChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => setOnline(true));
  window.addEventListener("offline", () => setOnline(false));
}

// ----- fallback menu (ERPNext-shaped) -------------------------------------
// Used when Kong is unreachable so the kiosk still shows products and can
// accept orders (queued locally until Kong is back).
export const FALLBACK_MENU = {
  categories: [{ id: "all", label: "All" }],
  menu: [
    {
      id: "fb-burger",
      name: "Crispy Chicken Burger",
      price: 199.00,
      image: null,
      category: "burgers",
      qtyAvailable: 99,
      inStock: true,
      desc: "Hand-breaded chicken patty, lettuce, tomato, special sauce."
    },
    {
      id: "fb-rice",
      name: "Crispy Rice Bowl",
      price: 149.00,
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Garlic rice with crispy chicken and pickled vegetables."
    },
    {
      id: "fb-pasta",
      name: "Creamy Pasta",
      price: 169.00,
      image: null,
      category: "pasta",
      qtyAvailable: 99,
      inStock: true,
      desc: "Penne in garlic cream sauce with parmesan."
    },
    {
      id: "fb-snacks",
      name: "Crispy Fries",
      price: 89.00,
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Salted fries with house dip."
    },
    {
      id: "fb-drinks",
      name: "Iced Tea",
      price: 59.00,
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Brewed iced tea, lightly sweetened."
    }
  ]
};

const PENDING_KEY = "crispy-haven-kiosk:pending-orders";

function readPending() {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writePending(orders) {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(orders));
  } catch {
    /* storage unavailable */
  }
}

export function getPendingOrders() {
  return readPending();
}

export function getPendingCount() {
  return readPending().length;
}

// ----- request -------------------------------------------------------------
async function request(method, path, { body, signal } = {}) {
  const url = baseUrl() + path;
  const headers = { "Content-Type": "application/json" };
  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    setOnline(false);
    throw new ApiError(0, "Cannot reach the restaurant gateway (Kong). Check your connection and try again.");
  }
  let data;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    throw new ApiError(res.status, data.error || data.message || res.statusText || "Request failed", data);
  }
  setOnline(true);
  return data;
}

export const Menu = {
  // GET /api/v1/menu -> { categories, menu }  (public route, no JWT)
  fetch: async (signal) => {
    try {
      const data = await request("GET", "/menu", { signal });
      setOnline(true);
      return data;
    } catch (err) {
      setOnline(false);
      // Kong down: serve fallback menu instead of a blank screen.
      return FALLBACK_MENU;
    }
  }
};

// Raw Kong submission (no auto-flush, no offline queue).
async function submitOrder(payload, signal) {
  const result = await request("POST", "/orders", { body: payload, signal });
  setOnline(true);
  return result;
}

export const Orders = {
  // POST /api/v1/orders -> public order creation (public route, no JWT)
  // Body: { orderType, clientRef, items: [{ id, quantity }] }
  create: async (payload, signal) => {
    // Offline: queue locally, return a local order reference immediately.
    if (!isOnline()) {
      const pending = readPending();
      const localRef = `local-${crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random()}`;
      const entry = {
        id: localRef,
        clientRef: payload.clientRef,
        orderType: payload.orderType,
        tableNumber: payload.tableNumber || null,
        items: payload.items,
        createdAt: Date.now()
      };
      pending.push(entry);
      writePending(pending);
      return {
        orderId: localRef,
        orderNumber: localRef,
        status: "queued",
        message: "Kong is offline. Order saved locally and will be submitted when the connection returns."
      };
    }

    try {
      const result = await submitOrder(payload, signal);
      // Kong is reachable: flush any previously queued orders.
      await flushPending();
      return result;
    } catch (err) {
      setOnline(false);
      throw err;
    }
  }
};

// Replay queued orders to Kong once connectivity returns.
export async function flushPending() {
  const pending = readPending();
  if (!pending.length) return 0;

  const remaining = [];
  for (const entry of pending) {
    try {
      await submitOrder(
        { orderType: entry.orderType, clientRef: entry.clientRef, items: entry.items, tableNumber: entry.tableNumber },
        undefined // no abort signal for replay
      );
    } catch {
      // Still unreachable: keep it queued.
      remaining.push(entry);
    }
  }
  writePending(remaining);
  return pending.length - remaining.length;
}
