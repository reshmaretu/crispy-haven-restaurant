import { parseUnpaidOrderTtlMinutes } from "./unpaid-order.js";

export const port = Number(process.env.PORT || 3000);
export function isInfrastructureOnly(env = process.env) {
  return env.CH_INFRASTRUCTURE_ONLY === "true";
}

export const erpnextUrl = (process.env.ERPNEXT_URL || "http://erpnext-backend:8000").replace(/\/$/, "");
export const erpnextFrontendUrl = (process.env.ERPNEXT_FRONTEND_URL || "http://test-erpnext-frontend:8080").replace(/\/$/, "");
export const erpnextSite = process.env.ERPNEXT_SITE || "site1.local";
export const apiKey = process.env.ERPNEXT_API_KEY;
export const apiSecret = process.env.ERPNEXT_API_SECRET;
export const jwtSecret = process.env.JWT_SECRET;
export const jwtIssuer = process.env.JWT_ISSUER || "crispy-haven-local";
export const jwtKey = process.env.JWT_KEY || "crispy-haven-local";
export const jwtAudience = process.env.JWT_AUDIENCE || "crispy-haven-adapter";
export const jwtKeyring = new Map([[jwtKey, jwtSecret]]);
const previousJwtSecret = process.env.JWT_PREVIOUS_SECRET;
const previousJwtKey = process.env.JWT_PREVIOUS_KEY;
if (previousJwtSecret && previousJwtKey && previousJwtKey !== jwtKey) {
  jwtKeyring.set(previousJwtKey, previousJwtSecret);
}
export const warehouse = process.env.ERPNEXT_WAREHOUSE || "Main-Kitchen CH";
export const demoMode = process.env.CH_DEMO_MODE === "true";
export function parseAllowedOrigins(env = process.env) {
  return (env.CH_ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}
export const allowedOrigins = parseAllowedOrigins();
export const paymentDemoBaseUrl = process.env.PAYMENT_DEMO_BASE_URL || "";
export const paymentDemoOrigin = validatePaymentDemoBaseUrl(paymentDemoBaseUrl)
  ? new URL(paymentDemoBaseUrl).origin
  : null;
export const unpaidOrderTtlMs = parseUnpaidOrderTtlMinutes(process.env.UNPAID_ORDER_TTL_MINUTES) * 60 * 1000;
export const redisUrl = process.env.REDIS_URL || "redis://crispy-haven-payment-locks:6379";
export const APPROVED_IMAGE_PROXY_SCHEMES = new Set(["http:", "https:"]);
// The Frappe frontend publishes on port 8081 when it runs on its own machine,
// so the allowed ports have to be configurable. The default covers the
// single-machine deployment, where the frontend is reached on 8080.
export const APPROVED_IMAGE_PROXY_PORTS = new Set(
  (process.env.APPROVED_IMAGE_PROXY_PORTS || "80,443,8080")
    .split(",")
    .map((port) => Number(port.trim()))
    .filter((port) => Number.isInteger(port) && port > 0)
);
export const APPROVED_IMAGE_PROXY_HOSTNAMES = new Set(
  (process.env.APPROVED_IMAGE_PROXY_HOSTNAMES || "").split(",").map((host) => host.trim()).filter(Boolean)
);

export function validateErpnextFrontendUrl(url, env = process.env) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const approvedPorts = env.APPROVED_IMAGE_PROXY_PORTS
    ? new Set(
        env.APPROVED_IMAGE_PROXY_PORTS.split(",")
          .map((port) => Number(port.trim()))
          .filter((port) => Number.isInteger(port) && port > 0)
      )
    : APPROVED_IMAGE_PROXY_PORTS;
  const approvedHostnames = env.APPROVED_IMAGE_PROXY_HOSTNAMES
    ? new Set(
        env.APPROVED_IMAGE_PROXY_HOSTNAMES.split(",").map((host) => host.trim()).filter(Boolean)
      )
    : APPROVED_IMAGE_PROXY_HOSTNAMES;
  if (!APPROVED_IMAGE_PROXY_SCHEMES.has(parsed.protocol)) return false;
  if (!approvedHostnames.has(parsed.hostname)) return false;
  if (parsed.port && !approvedPorts.has(Number(parsed.port))) return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  return !parsed.pathname || parsed.pathname === "/";
}

export function validatePaymentDemoBaseUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== "https:" ||
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname && parsed.pathname !== "/")
  ) {
    return false;
  }
  return true;
}

export const IMAGE_CONTENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export function validateRequiredSecrets() {
  const missing = [];
  if (!apiKey) missing.push("ERPNEXT_API_KEY");
  if (!apiSecret) missing.push("ERPNEXT_API_SECRET");
  if (!jwtSecret) missing.push("JWT_SECRET");
  if (Boolean(previousJwtSecret) !== Boolean(previousJwtKey)) {
    missing.push("JWT_PREVIOUS_SECRET and JWT_PREVIOUS_KEY must be configured together");
  }
  if (previousJwtKey && previousJwtKey === jwtKey) {
    missing.push("JWT_PREVIOUS_KEY must differ from JWT_KEY");
  }
  if (missing.length) throw new Error(`${missing.join(", ")} are required`);
}
