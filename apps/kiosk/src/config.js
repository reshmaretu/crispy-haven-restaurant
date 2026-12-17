// Single place that reads build-time env. The browser only ever talks to /api/v1
// (via Vite -> Kong CE :8000). Never directly to the adapter or ERPNext.
export const API_BASE = import.meta.env.VITE_API_BASE || "/api/v1";
export const VAT_RATE = 0.12; // 12% VAT-inclusive (menu prices include VAT)
export const ORDER_SUBMIT_TTL_MS = 30000;
