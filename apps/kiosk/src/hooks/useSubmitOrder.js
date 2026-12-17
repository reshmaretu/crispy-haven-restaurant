import { useCallback, useEffect, useReducer, useRef } from "react";
import { Orders } from "../lib/api.js";
import { validateCart } from "../lib/api.js";
import {
  STATUS, attemptReducer, initialAttempt, newClientRef, restoreAttempt, serializeAttempt
} from "../lib/orderAttempt.js";

const KEY = "crispy-haven.kiosk.attempt";
const SUBMIT_TIMEOUT_MS = 30000; // ERPNext order creation has been observed at ~9s
const store = {
  get: () => { try { return sessionStorage.getItem(KEY); } catch { return null; } },
  set: (v) => { try { v == null ? sessionStorage.removeItem(KEY) : sessionStorage.setItem(KEY, v); } catch { /* storage unavailable */ } }
};

/**
 * Kiosk order submission: idle -> submitting -> confirmed | rejected | unknown.
 * - a synchronous lock (ref) blocks rapid double taps before React re-renders
 * - one clientRef per attempt; kept (with the same items) when the outcome is unknown
 * - the attempt is mirrored to sessionStorage so a reload cannot forget it
 */
export function useSubmitOrder() {
  const [attempt, dispatch] = useReducer(attemptReducer, null, () => restoreAttempt(store.get()));
  const latest = useRef(attempt);
  latest.current = attempt;
  const inFlight = useRef(false);

  useEffect(() => { store.set(serializeAttempt(attempt)); }, [attempt]);

  const submit = useCallback(async (cartLines, orderType, tableNumber) => {
    if (inFlight.current) return;
    const cur = latest.current;
    if (cur.status === STATUS.CONFIRMED) return;
    inFlight.current = true;

    const retrying = cur.status === STATUS.UNKNOWN;
    const clientRef = retrying ? cur.clientRef : newClientRef();
    const lines = retrying ? cur.lines : (Array.isArray(cartLines) ? cartLines : []).map(({ id, name, price, quantity }) => ({ id, name, price, quantity }));

    // Reject invalid carts before any submission attempt.
    const cartValidation = validateCart(lines);
    if (!cartValidation.valid) {
      dispatch({ type: "FAILED", error: new Error(cartValidation.reason) });
      inFlight.current = false;
      return;
    }

    const type = (retrying ? cur.orderType : orderType) || "dine-in";
    const table = retrying ? cur.tableNumber : tableNumber;

    const next = attemptReducer(cur, { type: "SUBMIT", clientRef, orderType: type, tableNumber: table, lines });
    store.set(serializeAttempt(next)); // persist BEFORE the request leaves
    dispatch({ type: "SUBMIT", clientRef, orderType: type, tableNumber: table, lines });

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SUBMIT_TIMEOUT_MS);
    try {
      const res = await Orders.create(
        { orderType: type, clientRef, items: (Array.isArray(lines) ? lines : []).map(({ id, quantity }) => ({ id, quantity })) },
        ctrl.signal
      );
      if (!res || !res.orderId) throw new Error("Response had no order number"); // no status => treated as unknown
      const order = {
        orderId: res.orderId,
        displayOrderNumber: res.displayOrderNumber || null,
        publicOrderNumber: res.publicOrderNumber || res.orderId
      };
      if (res.status === "queued") {
        dispatch({ type: "CONFIRMED", order: { ...order, isQueued: true } });
      } else {
        dispatch({ type: "CONFIRMED", order });
      }
    } catch (error) {
      dispatch({ type: "FAILED", error });
    } finally {
      clearTimeout(timer);
      inFlight.current = false;
    }
  }, []);

  const reset = useCallback(() => { store.set(null); dispatch({ type: "RESET" }); }, []);
  const confirmRecovered = useCallback((orderId) => {
    dispatch({ type: "CONFIRMED", order: { orderId } });
  }, []);

  return { attempt, submit, reset, confirmRecovered, isSubmitting: attempt.status === STATUS.SUBMITTING };
}
