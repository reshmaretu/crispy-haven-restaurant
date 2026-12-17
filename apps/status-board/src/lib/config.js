// Single place that reads build-time env. The browser only ever talks to /api/v1 (via Vite -> Kong).
export const API_BASE = import.meta.env.VITE_API_BASE || "/api/v1";
export const USE_MOCK = import.meta.env.VITE_USE_MOCK === "true";
export const POLL_MS = 2000;       // orders / status
export const STATUS_MAX_PER_COLUMN = 18;
