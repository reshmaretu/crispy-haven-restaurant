import { API_BASE, USE_MOCK } from "./config.js";

export class ApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.name = "ApiError";
    this.status = status; // 0 = gateway unreachable / network failure
    this.data = data || {};
  }
}

// JWT lives in memory only; refresh before the Adapter's 15-minute access-token expiry.
// Adapter access tokens expire after 15 minutes; refresh two minutes before that.
const SESSION_TTL_MS = 15 * 60 * 1000;
const REFRESH_SKEW_MS = 2 * 60 * 1000;

let session = { token: null, user: null, expiresAt: 0 };
let refreshPromise = null;
export const UNAUTHORIZED_EVENT = "crispy-haven:unauthorized";

function clearSession() {
  session = { token: null, user: null, expiresAt: 0 };
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
}

function applySession(nextToken, nextUser, expiresAt = Date.now() + SESSION_TTL_MS) {
  session = { token: nextToken, user: nextUser, expiresAt };
}

async function refreshSessionIfNeeded() {
  if (!session.token) return;
  if (Date.now() < session.expiresAt - REFRESH_SKEW_MS) return;
  if (refreshPromise) return refreshPromise;

  const tokenBeingRefreshed = session.token;
  refreshPromise = (async () => {
    try {
      const result = await request("POST", "/auth/refresh", { retryOnUnauthorized: false, skipRefresh: true });
      // Do not overwrite a newer login/logout transition with a stale refresh result.
      if (session.token !== tokenBeingRefreshed) return;
      const nextExpiresAt = result?.expiresAt ? Number(result.expiresAt) : Date.now() + SESSION_TTL_MS;
      applySession(result?.token || tokenBeingRefreshed, session.user, nextExpiresAt);
    } catch (error) {
      if (session.token === tokenBeingRefreshed) clearSession();
      throw error;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function request(method, path, { body, query, signal, headers: requestHeaders = {}, skipAuth = false, skipRefresh = false, retryOnUnauthorized = true } = {}) {
  if (USE_MOCK) throw new ApiError(0, "Mock mode is not supported in the React app. Set VITE_USE_MOCK=false.");

  if (!skipAuth && !skipRefresh && session.token) {
    await refreshSessionIfNeeded();
  }

  const url = new URL(API_BASE + path, window.location.origin);
  Object.entries(query || {}).forEach(([k, v]) => v != null && url.searchParams.set(k, v));
  const headers = { "Content-Type": "application/json", ...requestHeaders };
  if (!skipAuth && session.token) headers.Authorization = "Bearer " + session.token;

  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError(0, "Cannot reach the restaurant gateway.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && retryOnUnauthorized && session.token) {
      clearSession();
    }
    const message = typeof data.error === "string" ? data.error : data.error?.message || res.statusText;
    throw new ApiError(res.status, message, data);
  }
  return data;
}

const enc = encodeURIComponent;

function normalizeOrder(order) {
  const invalidOrder = () => new ApiError(502, "The order queue contains an incomplete order.");
  if (!order || typeof order !== "object" || Array.isArray(order)) throw invalidOrder();

  const rawId = order.orderId ?? order.id;
  const id = rawId == null ? "" : String(rawId).trim();
  const rawTotal = order.total;
  const total = Number(rawTotal);
  const createdAt = order.createdAt ?? order.created_at;
  const rawOrderType = String(order.orderType ?? order.order_type ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  const orderType = {
    "dine-in": "dine-in",
    dinein: "dine-in",
    "take-out": "take-out",
    takeout: "take-out"
  }[rawOrderType];
  const rawPaymentStatus = String(order.paymentState ?? order.paymentStatus ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const paymentStatus = {
    pending: "pending",
    paid: "paid",
    advance_confirmed: "advance_confirmed",
    simulated: "paid",
    refunded: "refunded",
    unknown: "unknown"
  }[rawPaymentStatus];
  const rawFulfillmentStatus = String(order.status ?? order.fulfillmentStatus ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  const fulfillmentStatus = {
    received: "received",
    "awaiting-payment": "received",
    "awaiting-kitchen": "received",
    preparing: "preparing",
    ready: "ready",
    completed: "completed",
    cancelled: "cancelled",
    canceled: "cancelled",
    voided: "cancelled",
    expired: "expired",
    rejected: "cancelled"
  }[rawFulfillmentStatus];
  const normalizedPaymentStatus = fulfillmentStatus === "expired" && paymentStatus === "pending"
    ? "expired"
    : paymentStatus;

  if (
    !id ||
    !Number.isFinite(total) ||
    rawTotal == null ||
    typeof createdAt !== "string" ||
    !Number.isFinite(Date.parse(createdAt)) ||
    !orderType ||
    !normalizedPaymentStatus ||
    !fulfillmentStatus ||
    !Array.isArray(order.items)
  ) {
    throw invalidOrder();
  }

  const items = order.items.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw invalidOrder();
    const rawItemId = item.itemCode ?? item.item_code ?? item.id;
    const rawName = item.itemName ?? item.item_name ?? item.name;
    const rawPrice = item.unitPrice ?? item.unit_price ?? item.rate ?? item.price;
    const rawQuantity = item.quantity ?? item.qty;
    const price = Number(rawPrice);
    const quantity = Number(rawQuantity);
    if (
      rawItemId == null ||
      !String(rawItemId).trim() ||
      rawName == null ||
      !String(rawName).trim() ||
      rawPrice == null ||
      !Number.isFinite(price) ||
      price < 0 ||
      rawQuantity == null ||
      !Number.isFinite(quantity) ||
      quantity <= 0
    ) {
      throw invalidOrder();
    }
    return {
      ...item,
      id: String(rawItemId),
      name: String(rawName),
      price,
      quantity
    };
  });

  const publicOrderNumber = order.publicOrderNumber ?? order.public_order_number ?? id;
  const rawDisplayOrderNumber = order.displayOrderNumber ?? order.display_order_number;
  const displayOrderNumber = rawDisplayOrderNumber == null
    ? null
    : String(rawDisplayOrderNumber).trim();
  if (displayOrderNumber !== null && !/^\d+$/.test(displayOrderNumber)) {
    throw invalidOrder();
  }
  return {
    ...order,
    id,
    publicOrderNumber: String(publicOrderNumber),
    displayOrderNumber,
    orderType,
    createdAt,
    total,
    paymentStatus: normalizedPaymentStatus,
    fulfillmentStatus,
    items
  };
}

async function getReceiptWithRetry(id) {
  const retryable = (error) =>
    (error?.status === 409 && error.message === "A receipt is available after payment is committed.") ||
    (error?.status === 404 && error.message === "No committed payment receipt was found.");

  for (let attempt = 0; ; attempt += 1) {
    try {
      const result = await request("GET", "/orders/" + enc(id) + "/receipt");
      if (
        !result ||
        typeof result.orderId !== "string" ||
        !result.orderId ||
        typeof result.publicOrderNumber !== "string" ||
        !result.publicOrderNumber ||
        typeof result.invoiceNumber !== "string" ||
        !result.invoiceNumber ||
        typeof result.issuedAt !== "string" ||
        !Number.isFinite(Date.parse(result.issuedAt)) ||
        typeof result.currency !== "string" ||
        !Array.isArray(result.items) ||
        !result.items.every((item) =>
          typeof item?.itemCode === "string" &&
          typeof item?.itemName === "string" &&
          Number.isFinite(Number(item.quantity)) &&
          Number(item.quantity) > 0 &&
          Number.isFinite(Number(item.unitPrice)) &&
          Number.isFinite(Number(item.lineTotal))
        ) ||
        !Number.isFinite(Number(result.totals?.subtotal)) ||
        !Number.isFinite(Number(result.totals?.tax)) ||
        !Number.isFinite(Number(result.totals?.total)) ||
        !Array.isArray(result.tenders) ||
        result.tenders.length !== 1 ||
        typeof result.tenders[0]?.method !== "string" ||
        !Number.isFinite(Number(result.tenders[0]?.amount))
      ) {
        throw new ApiError(502, "The committed receipt is incomplete.");
      }
      return result;
    } catch (error) {
      if (!retryable(error) || attempt >= 3) throw error;
      await new Promise((resolve) => window.setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
}

export const Auth = {
  async login(username, password) {
    const r = await request("POST", "/auth/login", { body: { username, password }, skipAuth: true, retryOnUnauthorized: false });
    applySession(r.token, r.user, Date.now() + SESSION_TTL_MS);
    return r.user;
  },
  async logout() {
    try { await request("POST", "/auth/logout"); } catch { /* already gone */ }
    session = { token: null, user: null, expiresAt: 0 };
  },
  async refresh() {
    if (!session.token) return null;
    const r = await request("POST", "/auth/refresh", { retryOnUnauthorized: false, skipRefresh: true });
    const expiresAt = r?.expiresAt ? Number(r.expiresAt) : Date.now() + SESSION_TTL_MS;
    applySession(r?.token || session.token, session.user, expiresAt);
    return session.user;
  },
  user: () => session.user,
  isAuthenticated: () => Boolean(session.token)
};

export const Menu = {
  list: (signal) => request("GET", "/menu", { signal }) // { categories, menu }
};

export const Orders = {
  // Public. Item ids + quantities only; the server prices the order.
  // No paymentType/paymentStatus here: the kiosk never takes payment (BUG-002).
  create: (items, orderType, clientRef, signal) =>
    request("POST", "/orders", {
      signal,
      body: {
        orderType, clientRef,
        items: items.map((i) => ({ id: i.id, quantity: i.quantity }))
      }
    }),
  list: (signal) => request("GET", "/orders", { signal }).then((r) => {
    if (!Array.isArray(r?.orders)) {
      throw new ApiError(502, "The order queue response is invalid.");
    }
    return r.orders.map(normalizeOrder);
  }),
  modify: (id, items) =>
    request("PATCH", "/orders/" + enc(id), {
      body: { items: items.map((item) => ({ id: item.id, quantity: item.quantity })) }
    }).then((r) => r.order),
  setFulfillment: (id, fulfillmentStatus) =>
    request("PATCH", "/orders/" + enc(id), { body: { fulfillmentStatus } }).then((r) => r.order),
  void: (id, voidRequest) =>
    request("POST", "/orders/" + enc(id) + "/void", { body: voidRequest }),
  // Payment totals and discount eligibility are recomputed by ERPNext.
  pay: (id, payment) => request("POST", "/orders/pay", { body: { order_id: id, ...payment } }),
  startPaymentAttempt: (id, method, idempotencyKey, discountType = "NONE", discountId = "", discountIdVerified = false) =>
    request("POST", "/orders/" + enc(id) + "/payment-attempts", {
      body: { method, idempotencyKey, discountType, discountId, discountIdVerified }
    }),
  getPaymentAttempt: (id, attemptId) =>
    request("GET", "/orders/" + enc(id) + "/payment-attempts/" + enc(attemptId)),
  getPaymentAttemptQr: (id, attemptId) =>
    request("POST", "/orders/" + enc(id) + "/payment-attempts/" + enc(attemptId) + "/qr"),
  cancelPaymentAttempt: (id, attemptId) =>
    request("POST", "/orders/" + enc(id) + "/payment-attempts/" + enc(attemptId) + "/cancel", { body: {} }),
  simulateCardPaymentAttempt: (id, attemptId) =>
    request("POST", "/orders/" + enc(id) + "/payment-attempts/" + enc(attemptId) + "/simulate-card", { body: {} }),
  refund: (id, refund) =>
    request("POST", "/orders/" + enc(id) + "/refund", { body: refund }).then((r) => r.order),
  receipt: getReceiptWithRetry
};

export const Payments = {
  getEWalletDemoStatus: (attemptId, capability) =>
    request("GET", "/demo/payment-attempts/" + enc(attemptId) + "/status", {
      headers: { Authorization: "EWalletCapability " + capability },
      skipAuth: true,
      retryOnUnauthorized: false
    }),
  submitEWalletDemoResult: (attemptId, capability) =>
    request("POST", "/demo/payment-attempts/" + enc(attemptId) + "/result", {
      body: {},
      headers: { Authorization: "EWalletCapability " + capability },
      skipAuth: true,
      retryOnUnauthorized: false
    })
};


