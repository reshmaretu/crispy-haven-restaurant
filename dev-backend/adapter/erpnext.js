/* =====================================================================
  ERPNext integration client
  All ERPNext /api/resource and /api/method communication lives here.
  Uses per-user Frappe sessions for actor-bound operations and the service
  key for non-actor operations.
  ===================================================================== */

import {
  erpnextUrl,
  erpnextSite,
  apiKey,
  apiSecret,
  warehouse
} from "./config.js";

export const resource = (doctype) => `/api/resource/${encodeURIComponent(doctype)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let companyCache = null;

/**
 * Low-level ERPNext transport with retry handling.
 * Retries on ERPNext deadlocks and on GET connection failures.
 */
export async function erp(
  path,
  options = {},
  fetchFn = fetch,
  frappeSessionCookie = null
) {
  const MAX_RETRIES = 3; // original request plus at most two additional confirmed-deadlock retries

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const started = Date.now();
    const method = options.method || "GET";

    try {
      const headers = {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Frappe-Site-Name": erpnextSite,
        Authorization: `token ${apiKey}:${apiSecret}`,
        ...(options.headers || {})
      };
      if (frappeSessionCookie) {
        headers.Cookie = frappeSessionCookie;
        delete headers.Authorization;
      }

      const response = await fetchFn(`${erpnextUrl}${path}`, {
        ...options,
        headers
      });

      const data = await response.json().catch(() => ({}));
      const elapsed = Date.now() - started;

      console.log(
        `[erp] ${method} ${path.split("?")[0]} -> ${response.status} in ${elapsed}ms`
      );

      if (!response.ok) {
        const errorMessage = Array.isArray(data.errors)
          ? data.errors.find((entry) => typeof entry?.message === "string")?.message
          : null;
        let serverMessage = null;
        if (typeof data._server_messages === "string") {
          try {
            const messages = JSON.parse(data._server_messages);
            if (Array.isArray(messages)) {
              for (const entry of messages) {
                const parsed = typeof entry === "string" ? JSON.parse(entry) : entry;
                if (typeof parsed?.message === "string") {
                  serverMessage = parsed.message;
                  break;
                }
              }
            }
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
          }
        }
        const exceptionMessage =
          typeof data.exception === "string"
            ? data.exception.match(/(?:PermissionError|ValidationError):\s*([^\r\n]+)/)?.[1]
            : null;
        const message =
          data._error_message ||
          errorMessage ||
          serverMessage ||
          (typeof data.message === "string" ? data.message : null) ||
          exceptionMessage ||
          response.statusText;

        const isDeadlock =
          /QueryDeadlockError|Deadlock/i.test(
            [data.exception, data.exc, message].map(String).join(" ")
          );

        if (isDeadlock && attempt < MAX_RETRIES) {
          console.warn(
            `[erp] transient ERPNext deadlock on ${path}; retry ${attempt + 1}/${MAX_RETRIES}`
          );
          await sleep(300 * attempt);
          continue;
        }

        const error = new Error(message);
        error.status = response.status;
        throw error;
      }

      return data.data ?? data.message ?? data;
    } catch (error) {
      const elapsed = Date.now() - started;

      console.log(
        `[erp] ${method} ${path.split("?")[0]} -> ERROR in ${elapsed}ms`
      );

      const isFetchFailure = /fetch failed|ECONNRESET|ETIMEDOUT|socket/i.test(
        String(error?.message || error)
      );

      if (isFetchFailure && method === "GET" && attempt < MAX_RETRIES) {
        console.warn(
          `[erp] transient connection failure on ${path}; retry ${attempt + 1}/${MAX_RETRIES}`
        );
        await sleep(300 * attempt);
        continue;
      }

      throw error;
    }
  }
}

export const post = (path, body) =>
  erp(path, { method: "POST", body: JSON.stringify(body) });

export function callCrispyHaven(
  method,
  body = {},
  httpMethod = "POST",
  frappeSessionCookie = null
) {
  const path = `/api/method/crispy_haven.api.${method}`;
  if (httpMethod !== "GET") {
    return erp(
      path,
      { method: "POST", body: JSON.stringify(body) },
      fetch,
      frappeSessionCookie
    );
  }
  const params = new URLSearchParams(
    Object.entries(body).map(([key, value]) => [key, String(value)])
  );
  return erp(`${path}?${params}`, {}, fetch, frappeSessionCookie);
}

export const put = (doctype, name, body) =>
  erp(`${resource(doctype)}/${encodeURIComponent(name)}`, {
    method: "PUT",
    body: JSON.stringify(body)
  });

/**
 * List ERPNext documents of a doctype with optional filters/fields/ordering.
 */
export function listDocs(doctype, { fields, filters, order_by, limit = 0 } = {}) {
  const params = new URLSearchParams();
  if (fields) params.set("fields", JSON.stringify(fields));
  if (filters) params.set("filters", JSON.stringify(filters));
  if (order_by) params.set("order_by", order_by);
  params.set("limit_page_length", String(limit));
  return erp(`${resource(doctype)}?${params}`);
}

/**
 * Resolve the ERPNext company from the configured warehouse (cached).
 */
export async function getCompany() {
  if (!companyCache) {
    const wh = await erp(`${resource("Warehouse")}/${encodeURIComponent(warehouse)}`);
    companyCache = wh.company;
  }
  return companyCache;
}
