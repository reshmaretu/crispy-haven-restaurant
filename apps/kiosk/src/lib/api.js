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

// ----- fallback menu (ERPNext-shaped) --------------------------------------
// Offline catalog assembled from the reconciled 47-item catalog encoded by
// test/fallback-menu.test.js and test/images.test.js. Those checks preserve
// the approved ids, names, categories, prices, and matching local assets.
//
// Fields marked "verified" come from the reconciled catalog (ids, names,
// categories, prices, image filenames). Descriptions are short local
// approximations and are NOT production-verified. Stock (qtyAvailable: 99,
// inStock: true) is an offline estimate; live stock cannot be verified offline.
export const FALLBACK_MENU = {
  categories: [
    { id: "burgers", label: "Burgers" },
    { id: "chicken", label: "Chicken" },
    { id: "rice", label: "Rice Meals" },
    { id: "pasta", label: "Pasta" },
    { id: "snacks", label: "Snacks" },
    { id: "drinks", label: "Drinks" },
    { id: "desserts", label: "Desserts" }
  ],
  menu: [
    {
      id: "beef-burger",
      name: "Classic Beef Burger",
      price: 149, // verified (reconciliation v2; production API)
      image: null,
      category: "burgers",
      qtyAvailable: 99, // Offline estimate only; live stock cannot be verified offline.
      inStock: true,
      desc: "Classic beef burger."
    },
    {
      id: "chicken-rice",
      name: "Chicken Rice Meal",
      price: 139, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99, // Offline estimate only; live stock cannot be verified offline.
      inStock: true,
      desc: "Chicken rice meal."
    },
    {
      id: "chicken-1pc",
      name: "1-Pc Crispy Chicken",
      price: 109, // verified (reconciliation v2; production API)
      image: null,
      category: "chicken",
      qtyAvailable: 99,
      inStock: true,
      desc: "Crispy fried chicken served with gravy."
    },
    {
      id: "chicken-burger",
      name: "Crispy Chicken Burger",
      price: 139, // verified (reconciliation v2; production API)
      image: null,
      category: "burgers",
      qtyAvailable: 99,
      inStock: true,
      desc: "Crispy chicken fillet, lettuce & creamy sauce."
    },
    {
      id: "iced-tea",
      name: "Iced Tea",
      price: 49, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Brewed iced tea, lightly sweetened."
    },
    {
      id: "chicken-2pc",
      name: "2-Pc Crispy Chicken",
      price: 179, // verified (reconciliation v2; production API)
      image: null,
      category: "chicken",
      qtyAvailable: 99,
      inStock: true,
      desc: "Two pieces of crispy fried chicken."
    },
    {
      id: "chicken-fillet",
      name: "Chicken Fillet",
      price: 129, // verified (reconciliation v2; production API)
      image: null,
      category: "chicken",
      qtyAvailable: 99,
      inStock: true,
      desc: "Grilled chicken fillet."
    },
    {
      id: "chicken-karaage",
      name: "Chicken Karaage",
      price: 99, // verified (reconciliation v2; production API)
      image: null,
      category: "chicken",
      qtyAvailable: 99,
      inStock: true,
      desc: "Japanese-style fried chicken bites."
    },
    {
      id: "chicken-orange",
      name: "Orange Chicken",
      price: 109, // verified (reconciliation v2; production API)
      image: null,
      category: "chicken",
      qtyAvailable: 99,
      inStock: true,
      desc: "Chicken in a sweet orange glaze."
    },
    {
      id: "chicken-poppers",
      name: "Chicken Poppers",
      price: 99, // verified (reconciliation v2; production API)
      image: null,
      category: "chicken",
      qtyAvailable: 99,
      inStock: true,
      desc: "Bite-sized crispy chicken poppers."
    },
    {
      id: "chicken-tenders",
      name: "Chicken Tenders",
      price: 109, // verified (reconciliation v2; production API)
      image: null,
      category: "chicken",
      qtyAvailable: 99,
      inStock: true,
      desc: "Crispy chicken tenderloins."
    },
    {
      id: "chicken-teriyaki",
      name: "Chicken Teriyaki",
      price: 159, // verified (reconciliation v2; production API)
      image: null,
      category: "chicken",
      qtyAvailable: 99,
      inStock: true,
      desc: "Chicken with teriyaki glaze."
    },
    {
      id: "beefsteak-rice",
      name: "Beef Steak Rice",
      price: 169, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Beef steak served over rice."
    },
    {
      id: "friedchicken-rice",
      name: "Fried Chicken Rice",
      price: 149, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Crispy fried chicken over rice."
    },
    {
      id: "rice-lechon",
      name: "Lechon Kawali",
      price: 250, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Crispy pork lechon with rice."
    },
    {
      id: "rice-pork",
      name: "Pork Tonkatsu",
      price: 250, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Breaded pork cutlet with rice."
    },
    {
      id: "rice-porkchop",
      name: "Breaded Porkchop",
      price: 109, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Breaded pork chop with rice."
    },
    {
      id: "rice-sisig",
      name: "Rice Sisig",
      price: 99, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Sisig served over rice."
    },
    {
      id: "rice-tapa",
      name: "Beef Tapa",
      price: 119, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Beef tapa with rice."
    },
    {
      id: "steamed-rice",
      name: "Steamed Rice",
      price: 25, // verified (reconciliation v2; production API)
      image: null,
      category: "rice",
      qtyAvailable: 99,
      inStock: true,
      desc: "Plain steamed rice."
    },
    {
      id: "baked-macaroni",
      name: "Baked Macaroni",
      price: 159, // verified (reconciliation v2; production API)
      image: null,
      category: "pasta",
      qtyAvailable: 99,
      inStock: true,
      desc: "Baked macaroni with cheese."
    },
    {
      id: "carbonara",
      name: "Carbonara",
      price: 149, // verified (reconciliation v2; production API)
      image: null,
      category: "pasta",
      qtyAvailable: 99,
      inStock: true,
      desc: "Classic carbonara pasta."
    },
    {
      id: "fried-noodle-regular",
      name: "Fried Noodles",
      price: 49, // verified (reconciliation v2; production API)
      image: null,
      category: "pasta",
      qtyAvailable: 99,
      inStock: true,
      desc: "Stir-fried noodles."
    },
    {
      id: "fried-noodles-egg",
      name: "Fried Noodles (/w Egg)",
      price: 59, // verified (reconciliation v2; production API)
      image: null,
      category: "pasta",
      qtyAvailable: 99,
      inStock: true,
      desc: "Stir-fried noodles with egg."
    },
    {
      id: "spaghetti",
      name: "Spaghetti",
      price: 129, // verified (reconciliation v2; production API)
      image: null,
      category: "pasta",
      qtyAvailable: 99,
      inStock: true,
      desc: "Spaghetti with meat sauce."
    },
    {
      id: "cheese-fries",
      name: "Cheese Fries",
      price: 99, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "French fries topped with cheese."
    },
    {
      id: "cheese-sticks",
      name: "Cheese Sticks",
      price: 49, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Mozzarella cheese sticks."
    },
    {
      id: "egg-sandwich",
      name: "Egg Sandwich",
      price: 40, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Egg sandwich."
    },
    {
      id: "egg-sandwich-cheese",
      name: "Egg Sandwich (/w Cheese)",
      price: 49, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Egg sandwich with cheese."
    },
    {
      id: "fries",
      name: "French Fries",
      price: 79, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Crispy french fries."
    },
    {
      id: "hash-browns",
      name: "Hash Browns",
      price: 49, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Crispy hash browns."
    },
    {
      id: "hotdog-overload",
      name: "Cheesy Hotdog Sandwich Overload",
      price: 79, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Cheesy hotdog sandwich overload."
    },
    {
      id: "hotdog-sandwich",
      name: "Hotdog Sandwich",
      price: 49, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Hotdog sandwich."
    },
    {
      id: "nachos",
      name: "Nachos",
      price: 59, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Nachos with cheese and toppings."
    },
    {
      id: "nuggets",
      name: "Chicken Nuggets",
      price: 109, // verified (reconciliation v2; production API)
      image: null,
      category: "snacks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Chicken nuggets."
    },
    {
      id: "choco-float",
      name: "Choco Float",
      price: 39, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Chocolate float drink."
    },
    {
      id: "chocolate-cake",
      name: "Chocolate Cake",
      price: 99, // verified (reconciliation v2; production API)
      image: null,
      category: "desserts",
      qtyAvailable: 99,
      inStock: true,
      desc: "Slice of chocolate cake."
    },
    {
      id: "coke",
      name: "Coke",
      price: 59, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Coca-Cola soft drink."
    },
    {
      id: "coke-float",
      name: "Coke Float",
      price: 39, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Coke float."
    },
    {
      id: "double-cheese",
      name: "Double Cheese Burger",
      price: 189, // verified (reconciliation v2; production API)
      image: null,
      category: "burgers",
      qtyAvailable: 99,
      inStock: true,
      desc: "Double cheese burger."
    },
    {
      id: "lemonade",
      name: "Lemonade",
      price: 59, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Freshly squeezed lemonade."
    },
    {
      id: "mountain-dew",
      name: "Mountain Dew",
      price: 35, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Mountain Dew soft drink."
    },
    {
      id: "royal",
      name: "Royal",
      price: 35, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Royal soft drink."
    },
    {
      id: "sprite",
      name: "Sprite",
      price: 35, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Sprite soft drink."
    },
    {
      id: "water",
      name: "Bottled Water",
      price: 25, // verified (reconciliation v2; production API)
      image: null,
      category: "drinks",
      qtyAvailable: 99,
      inStock: true,
      desc: "Bottled water."
    },
    {
      id: "ice-cream",
      name: "Ice Cream",
      price: 79, // verified (reconciliation v2; production API)
      image: null,
      category: "desserts",
      qtyAvailable: 99,
      inStock: true,
      desc: "Ice cream scoop."
    },
    {
      id: "sundae",
      name: "Sundae",
      price: 69, // verified (reconciliation v2; production API)
      image: null,
      category: "desserts",
      qtyAvailable: 99,
      inStock: true,
      desc: "Ice cream sundae."
    }
  ]
};

const PENDING_KEY = "crispy-haven-kiosk:pending-orders";
const REJECTED_KEY = "crispy-haven-kiosk:rejected-orders";

// ----- online / offline state ----------------------------------------------
let online = navigator.onLine !== false;
let wasOffline = false;
const listeners = new Set();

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
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function writePending(orders) {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(orders)); } catch { /* storage unavailable */ }
}

export function getPendingOrders() { return readPending(); }

export function getPendingCount() { return readPending().length; }

function readRejected() {
  try {
    const raw = localStorage.getItem(REJECTED_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function writeRejected(orders) {
  try { localStorage.setItem(REJECTED_KEY, JSON.stringify(orders)); } catch { /* storage unavailable */ }
}

export function getRejectedOrders() { return readRejected(); }

export function getRejectedCount() { return readRejected().length; }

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
  writePending(pending);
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
      items: (Array.isArray(payload.items) ? payload.items : []).map((i) => ({
        id: i.id,
        quantity: i.quantity
      }))
    };
    // Already offline â†’ queue immediately without attempting the request.
    if (!isOnline()) {
      return queueOrder(payload);
    }
    try {
      const result = await submitOrder(payload, signal);
      return result;
    } catch (err) {
      if (err.name === "AbortError") throw err;
      // Definite rejections (4xx) are not retried or queued.
      if (err.status && err.status >= 400 && err.status < 500) throw err;
      setOnline(false);
      return queueOrder(payload);
    }
  }
};

export async function flushPending() {
  const pending = readPending();
  if (!pending.length) return 0;
  const remaining = [];
  const rejected = [];
  let flushed = 0; // orders successfully replayed to Kong
  for (const entry of pending) {
    try {
      await submitOrder(
        { orderType: entry.orderType || "dine-in", clientRef: entry.clientRef, items: entry.items, tableNumber: entry.tableNumber },
        undefined
      );
      flushed++;
    } catch (err) {
      // Definite rejections (4xx) are not retried — they are moved to rejected.
      if (err.status && err.status >= 400 && err.status < 500) {
        rejected.push({ ...entry, status: "rejected", rejectedAt: Date.now(), rejectionCode: err.status });
        continue;
      }
      remaining.push(entry);
    }
  }
  writePending(remaining);
  if (rejected.length) {
    const existing = readRejected();
    writeRejected([...existing, ...rejected]);
  }
  return flushed;
}
