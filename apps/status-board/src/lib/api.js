import { API_BASE, USE_MOCK } from "./config.js";
import { normalizePublicStatusOrders } from "./statusBoard.js";

export class ApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.name = "ApiError";
    this.status = status; // 0 = gateway unreachable / network failure
    this.data = data || {};
  }
}

// JWT lives in memory only (same as legacy): a refresh returns staff to login.
const SESSION_TTL_MS = 30 * 60 * 1000;
const REFRESH_SKEW_MS = 2 * 60 * 1000;

let session = { token: null, user: null, expiresAt: 0 };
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

  try {
    const result = await request("POST", "/auth/refresh", { retryOnUnauthorized: false, skipRefresh: true });
    const nextExpiresAt = result?.expiresAt ? Number(result.expiresAt) : Date.now() + SESSION_TTL_MS;
    applySession(result?.token || session.token, session.user, nextExpiresAt);
  } catch (error) {
    clearSession();
    throw error;
  }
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
    throw new ApiError(res.status, data.error || res.statusText, data);
  }
  return data;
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

export const Status = {
  board: (signal) =>
    request("GET", "/status", { signal }).then((response) =>
      normalizePublicStatusOrders(response?.orders)
    )
};

