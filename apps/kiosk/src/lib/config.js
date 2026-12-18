// Single place that reads build-time env. The browser only ever talks to /api/v1 (via Vite -> Kong).
export const API_BASE = (import.meta.env && import.meta.env.VITE_API_BASE) || "/api/v1";
export const POLL_MS = 2000;       // orders / status
export const MENU_POLL_MS = 8000;  // kiosk menu + stock

export const KIOSK_CONFIRM_RETURN_MS = 30000;
export const KIOSK_IDLE_TIMEOUT_MS = 60000;
export const KIOSK_IDLE_WARNING_MS = 15000;
