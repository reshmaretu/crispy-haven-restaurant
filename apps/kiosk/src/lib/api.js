import { API_BASE } from "./config.js";

// ---------------------------------------------------------------------------
// Kong API service client with offline fallback.
// All calls are relative to API_BASE (/api/v1), which the Vite dev server
// proxies to http://localhost:8003 (Kong CE). The kiosk never calls the
// adapter or ERPNext directly and never holds staff credentials.
//
// Offline behaviour:
//   • When Kong is unreachable, GET /api/v1/menu falls back to FALLBACK_MENU.
//   • Orders placed while offline are queued in localStorage and replayed
//     to Kong automatically once connectivity returns.
// ---------------------------------------------------------------------------
export class ApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.name = "ApiError";
    this.status = status; // 0 = gateway unreachable / network failure
    this.data = data || {};
    this.code = typeof data?.error?.code === "string" ? data.error.code : null;
  }
}

// ----- fallback menu (canonical product catalog) -------------------------
// Generated from docs/product-catalog.csv; prices and IDs verified against the disposable menu endpoint.
// Stock values are estimates only; live stock and prices are authoritative when online.
export const FALLBACK_MENU = {
  categories: [{id: "burgers", "label": "Burgers"}, {id: "chicken-meals", "label": "Chicken Meals"}, {id: "pork-meals", "label": "Pork Meals"}, {id: "beef-meals", "label": "Beef Meals"}, {id: "pastas", "label": "Pastas"}, {id: "sides-and-snacks", "label": "Sides & Snacks"}, {id: "beverages-drinks", "label": "Beverages/Drinks"}, {id: "desserts", "label": "Desserts"}],
  menu: [{id: "classic-beef-burger", name: "Classic Beef Burger", category: "burgers", price: 79, image: null, qtyAvailable: 99, inStock: true, desc: "Savory beef patty topped with melted cheese, tangy pickles, ketchup, and mustard on a toasted sesame seed bun"}, {id: "crispy-chicken-burger", name: "Crispy Chicken Burger", category: "burgers", price: 89, image: null, qtyAvailable: 99, inStock: true, desc: "Golden breaded chicken fillet layered with crisp lettuce, fresh tomato, and savory sauce on a sesame seed bun."}, {id: "double-beef-cheese-burger", name: "Double Beef Cheese Burger", category: "burgers", price: 99, image: null, qtyAvailable: 99, inStock: true, desc: "Two savory beef patties stacked with double melted cheese slices, pickles, and rich sauce on a sesame seed bun."}, {id: "crispy-chicken-rice", name: "Crispy Chicken Rice", category: "chicken-meals", price: 109, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy fried chicken served with a scoop of steamed white rice and savory gravy."}, {id: "2pc-crispy-chicken-rice", name: "2-Pc Crispy Chicken Rice", category: "chicken-meals", price: 149, image: null, qtyAvailable: 99, inStock: true, desc: "Two pieces of crispy fried chicken paired with steamed white rice and savory gravy."}, {id: "chicken-nuggets", name: "Chicken Nuggets", category: "chicken-meals", price: 85, image: null, qtyAvailable: 99, inStock: true, desc: "Bite-sized golden breaded chicken nuggets with a tender white-meat interior."}, {id: "chicken-fillet", name: "Chicken Fillet", category: "chicken-meals", price: 85, image: null, qtyAvailable: 99, inStock: true, desc: "Crisp, golden-breaded boneless chicken fillet served hot."}, {id: "chicken-tenders", name: "Chicken Tenders", category: "chicken-meals", price: 109, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy breaded chicken tender strips served with a creamy dipping sauce."}, {id: "chicken-poppers", name: "Chicken Poppers", category: "chicken-meals", price: 99, image: null, qtyAvailable: 99, inStock: true, desc: "Crunchy, bite-sized crispy chicken poppers made for easy snacking."}, {id: "chicken-karaage", name: "Chicken Karaage", category: "chicken-meals", price: 119, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy, savory Japanese-style fried chicken bites served with dipping sauce."}, {id: "chicken-teriyaki", name: "Chicken Teriyaki", category: "chicken-meals", price: 119, image: null, qtyAvailable: 99, inStock: true, desc: "Tender chicken glazed in sweet-savory teriyaki sauce, topped with sesame seeds and scallions over steamed rice."}, {id: "orange-chicken", name: "Orange Chicken", category: "chicken-meals", price: 109, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy chicken tossed in a glossy, tangy-sweet orange glaze with sesame seeds."}, {id: "crispy-chicken-bucket", name: "Crispy Chicken Bucket", category: "chicken-meals", price: 579, image: null, qtyAvailable: 99, inStock: true, desc: "Shareable bucket packed with golden, crispy fried chicken pieces�great for groups."}, {id: "fried-chicken-rice", name: "Fried Chicken Rice", category: "chicken-meals", price: 99, image: null, qtyAvailable: 99, inStock: true, desc: "Savory fried rice stir-fried with tender chicken chunks, mixed vegetables, and seasonings."}, {id: "pork-tonkatsu", name: "Pork Tonkatsu", category: "pork-meals", price: 109, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy panko-breaded pork cutlet drizzled with savory tonkatsu sauce, served with steamed rice and slaw."}, {id: "letchon-kawali", name: "Letchon Kawali", category: "pork-meals", price: 99, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy deep-fried pork belly served with steamed white rice and spicy vinegar dipping sauce."}, {id: "breaded-porkchop", name: "Breaded Porkchop", category: "pork-meals", price: 109, image: null, qtyAvailable: 99, inStock: true, desc: "Golden breaded bone-in porkchop served alongside a portion of steamed white rice."}, {id: "pork-sisig", name: "Pork Sisig", category: "pork-meals", price: 99, image: null, qtyAvailable: 99, inStock: true, desc: "Savory chopped pork sisig topped with fried egg, minced onions, chili peppers, and creamy dressing."}, {id: "beef-steak", name: "Beef Steak", category: "beef-meals", price: 149, image: null, qtyAvailable: 99, inStock: true, desc: "Sliced seared beef served over steamed white rice with a soft-cooked egg and saut�ed greens."}, {id: "beef-tapa", name: "Beef Tapa", category: "beef-meals", price: 99, image: null, qtyAvailable: 99, inStock: true, desc: "Savory marinated beef tapa strips served with steamed white rice and a fried egg."}, {id: "spaghetti", name: "Spaghetti", category: "pastas", price: 69, image: null, qtyAvailable: 99, inStock: true, desc: "Classic spaghetti topped with rich meat-and-tomato sauce, grated cheese, and fresh basil."}, {id: "carbonara", name: "Carbonara", category: "pastas", price: 79, image: null, qtyAvailable: 99, inStock: true, desc: "Creamy pasta tossed with savory cured meat, grated cheese, and herbs."}, {id: "fried-noodles", name: "Fried Noodles", category: "pastas", price: 49, image: null, qtyAvailable: 99, inStock: true, desc: "Wok-tossed savory fried noodles with crisp vegetables."}, {id: "fried-noodles-eggs", name: "Fried Noodles (w/ Egg)", category: "pastas", price: 59, image: null, qtyAvailable: 99, inStock: true, desc: "Savory wok-fried noodles topped with a fried egg, sesame seeds, and scallions."}, {id: "baked-macaroni", name: "Baked Macaroni", category: "sides-and-snacks", price: 69, image: null, qtyAvailable: 99, inStock: true, desc: "Creamy baked macaroni topped with a golden, bubbly cheese crust."}, {id: "salted-french-fries", name: "French Fries", category: "sides-and-snacks", price: 49, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy, golden salted french fries served hot with ketchup."}, {id: "cheese-french-fries", name: "Cheese Fries", category: "sides-and-snacks", price: 59, image: null, qtyAvailable: 99, inStock: true, desc: "Golden french fries smothered in warm, melted cheese sauce."}, {id: "cheese-sticks", name: "Cheese Sticks", category: "sides-and-snacks", price: 49, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy breaded cheese sticks served with tangy marinara dipping sauce."}, {id: "hashbrowns", name: "Hashbrowns", category: "sides-and-snacks", price: 49, image: null, qtyAvailable: 99, inStock: true, desc: "Golden, crispy shredded potato hashbrowns fried until crunchy."}, {id: "nachos", name: "Nachos", category: "sides-and-snacks", price: 39, image: null, qtyAvailable: 99, inStock: true, desc: "Crispy tortilla chips loaded with melted cheese and seasoned meat topping."}, {id: "cheesy-hotdog-sandwich", name: "Cheesy Hotdog Sandwich", category: "sides-and-snacks", price: 49, image: null, qtyAvailable: 99, inStock: true, desc: "Savory hotdog tucked in a soft bun with condiments and melted cheese."}, {id: "cheesy-hotdog-sandwich-overload", name: "Cheesy Hotdog Sandwich Overload", category: "sides-and-snacks", price: 79, image: null, qtyAvailable: 99, inStock: true, desc: "Loaded hotdog on a sesame bun topped with shredded cheese, mustard, and crisp lettuce."}, {id: "egg-sandwich", name: "Egg Sandwich", category: "sides-and-snacks", price: 40, image: null, qtyAvailable: 99, inStock: true, desc: "Warm, soft sandwich bun filled with savory cooked egg."}, {id: "egg-cheese-sandwich", name: "Egg Cheese Sandwich", category: "sides-and-snacks", price: 49, image: null, qtyAvailable: 99, inStock: true, desc: "Toasted sesame bun layered with savory egg, melted cheese, and crispy bacon."}, {id: "steamed-rice", name: "Steamed Rice", category: "sides-and-snacks", price: 25, image: null, qtyAvailable: 99, inStock: true, desc: "A warm bowl of fluffy, steamed white rice."}, {id: "coke", name: "Coke", category: "beverages-drinks", price: 35, image: null, qtyAvailable: 99, inStock: true, desc: "Chilled, refreshing Coca-Cola served over ice."}, {id: "sprite", name: "Sprite", category: "beverages-drinks", price: 35, image: null, qtyAvailable: 99, inStock: true, desc: "Crisp, lemon-lime Sprite served chilled over ice."}, {id: "royal", name: "Royal", category: "beverages-drinks", price: 35, image: null, qtyAvailable: 99, inStock: true, desc: "Refreshing Royal orange soda served chilled over ice."}, {id: "mountain-dew", name: "Mountain Dew", category: "beverages-drinks", price: 35, image: null, qtyAvailable: 99, inStock: true, desc: "Bold, citrus-flavored Mountain Dew served chilled over ice."}, {id: "iced-tea", name: "Iced Tea", category: "beverages-drinks", price: 39, image: null, qtyAvailable: 99, inStock: true, desc: "Chilled, refreshing iced tea served over ice with a lemon wedge."}, {id: "lemonade", name: "Lemonade", category: "beverages-drinks", price: 39, image: null, qtyAvailable: 99, inStock: true, desc: "Tangy, refreshing lemonade served chilled with ice and lemon slices."}, {id: "coke-float", name: "Coke float", category: "beverages-drinks", price: 59, image: null, qtyAvailable: 99, inStock: true, desc: "Chilled Coca-Cola topped with creamy ice cream, whipped cream, and a cherry."}, {id: "choco-float", name: "Choco float", category: "beverages-drinks", price: 49, image: null, qtyAvailable: 99, inStock: true, desc: "Chilled chocolate float topped with creamy ice cream."}, {id: "sundae", name: "Sundae", category: "desserts", price: 39, image: null, qtyAvailable: 99, inStock: true, desc: "Creamy soft-serve topped with rich chocolate fudge sauce."}, {id: "chocolate-cake", name: "Chocolate Cake", category: "desserts", price: 60, image: null, qtyAvailable: 99, inStock: true, desc: "Rich, moist chocolate layer cake finished with chocolate frosting and curls."}, {id: "ice-cream", name: "Ice Cream", category: "desserts", price: 25, image: null, qtyAvailable: 99, inStock: true, desc: "Creamy scoop of sweet ice cream served in a dessert cup with wafer and fruit garnish."}]
};

const PENDING_KEY = "crispy-haven-kiosk:pending-orders";
const REJECTED_KEY = "crispy-haven-kiosk:rejected-orders";
const SYNCED_KEY = "crispy-haven-kiosk:synced-orders";

// ----- online / offline state ----------------------------------------------
let online = navigator.onLine !== false;
let wasOffline = false;
const listeners = new Set();
const pendingSyncListeners = new Set();
let flushPromise = null;

export function isOnline() {
  return online;
}

export function setOnline(next) {
  if (next === online) return;
  online = next;
  listeners.forEach((fn) => fn(next));
}

export function onOnlineChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => { setOnline(true); flushPending(); });
  window.addEventListener("offline", () => setOnline(false));
}

// ----- pending orders (localStorage) ---------------------------------------
function readPending() {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writePending(orders) {
  try {
    const serialized = JSON.stringify(orders);
    localStorage.setItem(PENDING_KEY, serialized);
    return localStorage.getItem(PENDING_KEY) === serialized;
  } catch {
    return false;
  }
}

export function getPendingOrders() { return readPending(); }

export function getPendingCount() { return readPending().length; }

function readRejected() {
  try {
    const raw = localStorage.getItem(REJECTED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writeRejected(orders) {
  try {
    const serialized = JSON.stringify(orders);
    localStorage.setItem(REJECTED_KEY, serialized);
    return localStorage.getItem(REJECTED_KEY) === serialized;
  } catch {
    return false;
  }
}

export function getRejectedOrders() { return readRejected(); }

export function getRejectedCount() { return readRejected().length; }

function readSynced() {
  try {
    const raw = localStorage.getItem(SYNCED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writeSynced(orders) {
  try {
    const serialized = JSON.stringify(orders);
    localStorage.setItem(SYNCED_KEY, serialized);
    return localStorage.getItem(SYNCED_KEY) === serialized;
  } catch {
    return false;
  }
}

export function getSyncedOrder(localId) {
  if (!localId) return null;
  return readSynced().find((entry) => entry.id === localId) || null;
}

export function getRejectedOrder(localId) {
  if (!localId) return null;
  return readRejected().find((entry) => entry.id === localId) || null;
}

export function onPendingSync(fn) {
  pendingSyncListeners.add(fn);
  return () => pendingSyncListeners.delete(fn);
}

function publishPendingSync(result) {
  for (const listener of pendingSyncListeners) {
    try { listener(result); } catch { /* one observer must not block queue persistence */ }
  }
}

function getResponseErrorMessage(data, statusText) {
  const error = data?.error;
  if (typeof error === "string" && error.trim()) return error;
  if (typeof error?.message === "string" && error.message.trim()) return error.message;
  if (typeof data?.message === "string" && data.message.trim()) return data.message;
  if (typeof error?.code === "string" && error.code.trim()) {
    return `${statusText || "Request failed"} (${error.code})`;
  }
  return statusText || "Request failed";
}

function newLocalRef() {
  return `local-${crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random()}`;
}

function queueOrder(payload) {
  const pending = readPending();
  const localRef = newLocalRef();
  const entry = {
    id: localRef,
    clientRef: payload.clientRef,
    orderType: payload.orderType,
    tableNumber: payload.tableNumber || null,
    items: payload.items,
    createdAt: Date.now(),
    status: "queued"
  };
  pending.push(entry);
  if (!writePending(pending)) {
    throw new ApiError(
      0,
      "This device could not save the offline order. Check browser storage settings or reconnect before trying again.",
      { error: { code: "OFFLINE_QUEUE_STORAGE_UNAVAILABLE" } }
    );
  }
  publishPendingSync({
    synced: [],
    rejected: [],
    pendingCount: getPendingCount(),
    rejectedCount: getRejectedCount()
  });
  return {
    orderId: localRef,
    orderNumber: localRef,
    status: "queued",
    message: "Kong is offline. Order saved locally and will be submitted when the connection returns."
  };
}

// ----- request -------------------------------------------------------------
async function request(method, path, { body, signal } = {}) {
  const url = new URL(API_BASE + path, window.location.origin);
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
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok) {
    throw new ApiError(res.status, getResponseErrorMessage(data, res.statusText), data);
  }
  setOnline(true);
  return data;
}

export const Menu = {
  list: async (signal) => {
    try {
      const data = await request("GET", "/menu", { signal });
      if (wasOffline) {
        flushPending();
        wasOffline = false;
      }
      return data;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      wasOffline = true;
      return FALLBACK_MENU;
    }
  }
};

// ----- cart validation -------------------------------------------------------
// Reject carts that cannot produce a valid order total before submission.
export function validateCart(cart) {
  if (!Array.isArray(cart) || cart.length === 0) {
    return { valid: false, reason: "Your cart is empty. Add items before checking out." };
  }

  for (const item of cart) {
    const price = Number(item?.price);
    if (!Number.isFinite(price) || price <= 0) {
      return {
        valid: false,
        reason: `Invalid price for ${item?.name || "an item"}. Please review your cart.`
      };
    }

    const quantity = Number(item?.quantity ?? item?.qty);
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 99) {
      return {
        valid: false,
        reason: `Invalid quantity for ${item?.name || "an item"}. Please review your cart.`
      };
    }
  }

  const total = cart.reduce(
    (sum, item) => sum + Number(item.price) * Number(item.quantity ?? item.qty),
    0
  );
  if (!Number.isFinite(total) || total <= 0) {
    return { valid: false, reason: "Invalid order total. Please review your cart." };
  }

  return { valid: true };
}

// Raw Kong submission (no auto-flush, no offline queue).
async function submitOrder(payload, signal) {
  const result = await request("POST", "/orders", { body: payload, signal });
  setOnline(true);
  return result;
}

export const Orders = {
  create: async (payload, signal) => {
    const body = {
      orderType: payload.orderType,
      clientRef: payload.clientRef,
      tableNumber: payload.tableNumber || null,
      items: (Array.isArray(payload.items) ? payload.items : []).map((i) => ({
        id: i.id,
        quantity: i.quantity
      }))
    };
    // Already offline â†’ queue immediately without attempting the request.
    if (!isOnline()) {
      return queueOrder(body);
    }
    try {
      return await submitOrder(body, signal);
    } catch (err) {
      if (err.name === "AbortError") throw err;
      // Definite rejections (4xx) are not retried or queued.
      if (err.status && err.status >= 400 && err.status < 500) throw err;
      setOnline(false);
      return queueOrder(body);
    }
  }
};

export function flushPending() {
  if (flushPromise) return flushPromise;
  flushPromise = flushPendingInternal().finally(() => {
    flushPromise = null;
  });
  return flushPromise;
}

async function flushPendingInternal() {
  const pending = readPending();
  if (!pending.length) return 0;
  const remaining = [];
  const rejected = [];
  const synced = [];
  let flushed = 0; // orders successfully replayed to Kong

  for (const entry of pending) {
    try {
      const result = await submitOrder(
        { orderType: entry.orderType || "dine-in", clientRef: entry.clientRef, items: entry.items, tableNumber: entry.tableNumber },
        undefined
      );
      if (
        !result?.orderId ||
        result.total == null ||
        !Number.isFinite(Number(result.total)) ||
        typeof result.currency !== "string" ||
        !result.currency.trim()
      ) {
        throw new Error("The gateway did not return an authoritative order number and total during offline synchronization.");
      }
      synced.push({
        id: entry.id,
        clientRef: entry.clientRef,
        syncedAt: Date.now(),
        order: {
          orderId: result.orderId,
          displayOrderNumber: result.displayOrderNumber || null,
          publicOrderNumber: result.publicOrderNumber || result.orderId,
          tableNumber: result.tableNumber || entry.tableNumber || null,
          total: Number(result.total),
          currency: result.currency
        }
      });
      flushed++;
    } catch (err) {
      // Definite rejections (4xx) are not retried — they are moved to rejected.
      if (err.status && err.status >= 400 && err.status < 500) {
        rejected.push({
          ...entry,
          status: "rejected",
          rejectedAt: Date.now(),
          rejectionCode: err.status,
          rejectionMessage: err.message || "The server rejected this offline order."
        });
        continue;
      }
      remaining.push(entry);
    }
  }

  // Persist the authoritative result mappings before removing queue entries.
  // If any storage write fails, leave the original queue intact so a later replay
  // can safely recover using the same server-side idempotency clientRef.
  if (synced.length) {
    const byLocalId = new Map(readSynced().map((entry) => [entry.id, entry]));
    for (const entry of synced) byLocalId.set(entry.id, entry);
    if (!writeSynced([...byLocalId.values()].slice(-50))) return 0;
  }
  if (rejected.length) {
    const byLocalId = new Map(readRejected().map((entry) => [entry.id, entry]));
    for (const entry of rejected) byLocalId.set(entry.id, entry);
    if (!writeRejected([...byLocalId.values()].slice(-50))) return 0;
  }
  if (!writePending(remaining)) return 0;

  publishPendingSync({
    synced,
    rejected,
    pendingCount: remaining.length,
    rejectedCount: getRejectedCount()
  });
  return flushed;
}
