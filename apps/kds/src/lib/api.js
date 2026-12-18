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

async function request(method, path, { body, query, signal, skipAuth = false, skipRefresh = false, retryOnUnauthorized = true } = {}) {
  if (USE_MOCK) throw new ApiError(0, "Mock mode is not supported in the React app. Set VITE_USE_MOCK=false.");

  if (!skipAuth && !skipRefresh && session.token) {
    await refreshSessionIfNeeded();
  }

  const url = new URL(API_BASE + path, window.location.origin);
  Object.entries(query || {}).forEach(([k, v]) => v != null && url.searchParams.set(k, v));
  const headers = { "Content-Type": "application/json" };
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

export const Orders = {
  kitchenQueue: (signal) =>
    request("GET", "/kitchen/queue", { signal }).then((r) => r.orders),
  updateChecklist: (id, checklistId, isComplete) =>
    request("PATCH", "/orders/" + enc(id) + "/checklists/" + enc(checklistId), {
      body: { isComplete }
    }).then((r) => r.checklist),
  setFulfillment: (id, fulfillmentStatus) =>
    request("PATCH", "/orders/" + enc(id), { body: { fulfillmentStatus } }).then((r) => r.order),
  reject: (id, rejection) =>
    request("POST", "/orders/" + enc(id) + "/reject", { body: rejection }),
};

