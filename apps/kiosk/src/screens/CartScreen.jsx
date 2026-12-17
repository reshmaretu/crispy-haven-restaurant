import { ArrowLeft, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import QuantityStepper from "../components/QuantityStepper.jsx";
import { peso } from "../format.js";
import { validateCart } from "../lib/api.js";

const VAT_RATE = 0.12;

export default function CartScreen({
  cart,
  orderType,
  tableNumber,
  onChangeQty,
  onRemove,
  onSetOrderType,
  onSetTableNumber,
  onBack,
  onSubmit,
  submitting,
  error,
  unknown,
  rejected
}) {
  const itemCount = useMemo(() => cart.reduce((s, l) => s + l.quantity, 0), [cart]);
  const subtotal = useMemo(() => cart.reduce((s, l) => s + l.quantity * l.price, 0), [cart]);
  const vat = subtotal * VAT_RATE;
  const total = subtotal; // menu prices are VAT-inclusive, payable = subtotal
  const isDineIn = orderType === "dine-in" || !orderType;
const cartValidation = validateCart(cart);
  const canSubmit = cart.length > 0 && !submitting && !unknown && !rejected && cartValidation.valid;

  const [tableInput, setTableInput] = useState(tableNumber || "");
  const segmentListRef = useRef(null);

  // Position the sliding segment indicator under the active option (matches cashier's Active|All toggle).
  useEffect(() => {
    const list = segmentListRef.current;
    if (!list) return;
    const place = () => {
      const active = list.querySelector('.segment-button[aria-pressed="true"]');
      if (!active) return;
      const listBox = list.getBoundingClientRect();
      const box = active.getBoundingClientRect();
      list.style.setProperty("--segment-indicator-x", `${box.left - listBox.left - 3.2}px`);
      list.style.setProperty("--segment-indicator-width", `${box.width}px`);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(list);
    for (const child of list.children) observer.observe(child);
    return () => observer.disconnect();
  }, [isDineIn, orderType, submitting]);

  return (
    <section className="screen cart-screen" aria-label="Review your order">
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">CH</div>
          <div>
            <div className="brand-name">Crispy Haven</div>
            <p className="brand-tag">Your order</p>
          </div>
        </div>
        <button type="button" className="btn btn--ghost" onClick={onBack} disabled={submitting}>
          <ArrowLeft size={18} aria-hidden="true" /> Back to menu
        </button>
      </header>

      <div className="screen-content">
        {error && (
          <div className="error-panel" role="alert">
            {error}
          </div>
        )}
        {!cartValidation.valid && (
          <div className="error-panel" role="alert">
            {cartValidation.reason}
          </div>
        )}

        {cart.length === 0 && (
          <div className="empty">Your cart is empty. Add items from the menu.</div>
        )}

        <div className="cart-list">
          {cart.map((l) => (
            <div className="cart-row" key={l.id}>
              <div>
                <div className="cart-row-name">{l.name}</div>
                <div className="cart-row-price">{peso(l.price * l.quantity)}</div>
              </div>
              <div className="row">
                <QuantityStepper
                  value={l.quantity}
                  label={` of ${l.name}`}
                  disabled={submitting}
                  onChange={(q) => onChangeQty(l.id, q - l.quantity)}
                />
                <button
                  type="button"
                  className="remove-btn"
                  disabled={submitting}
                  onClick={() => onRemove(l.id)}
                  aria-label={`Remove ${l.name}`}
                >
                  <Trash2 size={16} aria-hidden="true" /> Remove
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Order type + table number */}
        <div className="order-type-panel">
          <div className="segment-control segment-control--compact" role="radiogroup" aria-label="Order type" ref={segmentListRef}>
            <motion.span className="segment-indicator" aria-hidden="true" />
            <button
              type="button"
              className={`segment-button${isDineIn ? " is-active" : ""}`}
              onClick={() => onSetOrderType("dine-in")}
              aria-pressed={isDineIn}
              disabled={submitting}
            >
              Dine-In
            </button>
            <button
              type="button"
              className={`segment-button${orderType === "take-out" ? " is-active" : ""}`}
              onClick={() => onSetOrderType("take-out")}
              aria-pressed={orderType === "take-out"}
              disabled={submitting}
            >
              Take-out
            </button>
          </div>
          {isDineIn && (
            <div className="table-number-wrap">
              <label className="table-label">Table number</label>
              <input
                type="text"
                value={tableInput}
                onChange={(e) => {
                  setTableInput(e.target.value);
                  onSetTableNumber(e.target.value);
                }}
                placeholder="e.g. 5"
                maxLength="4"
                disabled={submitting}
                aria-label="Table number"
              />
            </div>
          )}
        </div>

        {/* Ticket summary */}
        <div className="cart-bill">
          <div className="cart-bill-label">Ticket Summary</div>
          <div className="cart-bill-row">
            <span>Subtotal</span>
            <span>{peso(subtotal)}</span>
          </div>
          <div className="cart-bill-row">
            <span>12% VAT included</span>
            <span>{peso(vat)}</span>
          </div>
          <div className="cart-bill-divider" />
          <div className="cart-bill-total">
            <span>Total due</span>
            <span>{peso(total)}</span>
          </div>
        </div>

        <footer className="cart-footer">
          <button
            type="button"
            className="btn btn--outline cart-btn-back"
            onClick={onBack}
            disabled={submitting}
          >
            <ArrowLeft size={18} aria-hidden="true" /> Back to menu
          </button>
          <button
            type="button"
            className="btn btn--primary cart-btn-submit"
            onClick={unknown || rejected ? onSubmit : onSubmit}
            disabled={!canSubmit}
          >
            {submitting ? (
              <>
                <Loader2 size={18} className="spin" aria-hidden="true" />
                <span>Placing order…</span>
              </>
            ) : unknown || rejected ? (
              <>
                <RefreshCw size={18} aria-hidden="true" />
                <span>Check order</span>
              </>
            ) : (
              <>
                <span>Submit Order</span>
                <span className="submit-meta">• Pay at Cashier</span>
              </>
            )}
          </button>
        </footer>
      </div>
    </section>
  );
}
