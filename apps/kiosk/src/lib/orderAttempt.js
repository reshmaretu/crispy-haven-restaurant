// Order submission state machine (BUG-001). Pure functions, no React, so it can be unit-tested.
//
//   idle -> submitting -> confirmed
//                      -> rejected   (400 / 409 / 422: the server definitely refused it)
//                      -> unknown    (5xx / timeout / network: the order MAY exist)
//
// On `unknown` the same clientRef + same items are kept, so a retry can never create a second order.
export const STATUS = Object.freeze({
  IDLE: "idle", SUBMITTING: "submitting", CONFIRMED: "confirmed", REJECTED: "rejected", UNKNOWN: "unknown"
});

export const UNKNOWN_MESSAGE =
  "We couldn't confirm your order. It may already have been placed, so check it again instead of ordering twice.";

export const initialAttempt = () => ({
  status: STATUS.IDLE, clientRef: null, orderType: null, tableNumber: null, lines: [], order: null, error: ""
});

export function newClientRef(c = globalThis.crypto) {
  const id = c && c.randomUUID ? c.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `kiosk-${id}`;
}

const DEFINITE_REJECTION = new Set([400, 409, 422]);
export const classifyError = (err) =>
  err?.code === "OFFLINE_QUEUE_STORAGE_UNAVAILABLE" ||
  (err && DEFINITE_REJECTION.has(err.status))
    ? STATUS.REJECTED
    : STATUS.UNKNOWN;

export function attemptReducer(state, action) {
  const base = state && typeof state === "object" ? state : initialAttempt();

  switch (action.type) {
    case "SUBMIT":
      // Lock: ignore while a request is in flight or after it was confirmed.
      if (base.status === STATUS.SUBMITTING || base.status === STATUS.CONFIRMED) return base;
      if (base.status === STATUS.UNKNOWN) return { ...base, status: STATUS.SUBMITTING, error: "" }; // same ref + lines
      return {
        status: STATUS.SUBMITTING, clientRef: action.clientRef, orderType: action.orderType,
        tableNumber: action.tableNumber ?? null, lines: action.lines, order: null, error: ""
      };
    case "CONFIRMED":
      return { ...base, status: STATUS.CONFIRMED, clientRef: null, order: action.order, error: "" };
    case "SYNCED":
      if (base.status !== STATUS.CONFIRMED || !base.order?.isQueued) return base;
      return {
        ...base,
        order: { ...base.order, ...action.order, isQueued: false },
        error: ""
      };
    case "QUEUE_REJECTED":
      if (base.status !== STATUS.CONFIRMED || !base.order?.isQueued) return base;
      return {
        ...base,
        status: STATUS.REJECTED,
        order: null,
        error: action.error || "The server rejected this offline order. Please review it and try again."
      };
    case "FAILED":
      if (base.status !== STATUS.SUBMITTING) return base;
      if (classifyError(action.error) === STATUS.REJECTED) {
        return { ...initialAttempt(), status: STATUS.REJECTED, error: action.error.message || "The order was not accepted. Please review it." };
      }
      return { ...base, status: STATUS.UNKNOWN, error: UNKNOWN_MESSAGE };
    case "RESET":
      return initialAttempt();
    default:
      return base;
  }
}

/** What to keep in sessionStorage so confirmation / an uncertain outcome survives a reload. */
export function serializeAttempt(s) {
  if (!s || typeof s !== "object") return null;
  return [STATUS.SUBMITTING, STATUS.UNKNOWN, STATUS.CONFIRMED].includes(s.status) ? JSON.stringify(s) : null;
}

export function restoreAttempt(raw) {
  try {
    const s = JSON.parse(raw);
    if (!s || typeof s !== "object") return initialAttempt();
    if (s.status === STATUS.CONFIRMED && s.order && s.order.orderId) return s;
    // A reload mid-request means we do not know the outcome.
    if ((s.status === STATUS.SUBMITTING || s.status === STATUS.UNKNOWN) && s.clientRef && Array.isArray(s.lines) && s.lines.length) {
      return { ...s, status: STATUS.UNKNOWN, error: UNKNOWN_MESSAGE };
    }
  } catch { /* nothing usable stored */ }
  return initialAttempt();
}
