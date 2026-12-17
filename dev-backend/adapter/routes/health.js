/* =====================================================================
  Health route controller
  ===================================================================== */

import { erp } from "../erpnext.js";

const DEPENDENCY_TIMEOUT_MS = 2_000;
let readinessRedis = null;

export function health(_req, res) {
  return res.json({ ok: true });
}

export function configureReadinessRedis(redis) {
  readinessRedis = redis;
}

export async function ready(_req, res) {
  res.setHeader("Cache-Control", "no-store");
  const [erpnextResult, redisResult] = await Promise.allSettled([
    withTimeout(checkErpnext(), DEPENDENCY_TIMEOUT_MS),
    readinessRedis
      ? withTimeout(readinessRedis.ping(), DEPENDENCY_TIMEOUT_MS)
      : Promise.reject(new Error("Redis client is unavailable."))
  ]);
  const ok =
    erpnextResult.status === "fulfilled" &&
    erpnextResult.value === true &&
    redisResult.status === "fulfilled" &&
    redisResult.value === "PONG";
  return res.status(ok ? 200 : 503).json({ ok });
}

async function checkErpnext() {
  const result = await erp(
    "/api/method/frappe.ping",
    {},
    async (url, options) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), DEPENDENCY_TIMEOUT_MS);
      try {
        return await fetch(url, { ...options, signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
    }
  );
  return result === "pong";
}

function withTimeout(promise, timeoutMs) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Dependency check timed out.")), timeoutMs);
    })
  ]).finally(() => clearTimeout(timer));
}
