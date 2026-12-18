import { ArrowLeft, ArrowRight, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import AppHeader from "../components/AppHeader.jsx";
import RemovalConfirmDialog from "../components/RemovalConfirmDialog.jsx";
import QuantityStepper from "../components/QuantityStepper.jsx";
import { useReducedMotion } from "../hooks/useReducedMotion.js";
import { MotionNumberFlow } from "../components/MotionNumberFlow.jsx";
import { peso } from "../lib/format.js";
import { ProductImage } from "../components/ProductImage.jsx";
import { SkeletonReviewItem, SkeletonReviewBill } from "../components/Skeleton.jsx";

const VAT_RATE = 12 / 112; // 12% VAT-inclusive: vat = total * 12/112

export default function ReviewConfirmScreen({
  cart,
  loading = false,
  avail,
  locked,
  submitting,
  unknown,
  checking,
  message,
  orderType,
  tableNumber = "",
  onChange,
  onBack,
  onRemove,
  onPlaceOrder,
  onCheckOrder,
  motionEnabled,
  setMotionEnabled,
  setOrderType,
  setTableNumber,
  onHelp
}) {
  const safeCart = Array.isArray(cart) ? cart : [];
  const total = safeCart.reduce((s, l) => s + l.quantity * l.price, 0);
  const vat = total * VAT_RATE;
  const subtotal = total - vat;
  const itemCount = safeCart.reduce((s, l) => s + l.quantity, 0);
  const isDineIn = orderType === "dine-in" || !orderType;
  const normalizedTableNumber = String(tableNumber || "").trim().toUpperCase();
  const tableNumberValid = !normalizedTableNumber || /^T[0-9]{2}$/.test(normalizedTableNumber);
  const canSubmit = safeCart.length > 0 && !submitting && !checking && !!(orderType || "dine-in") && tableNumberValid;
  const [reducedMotion] = useReducedMotion();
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
  }, [isDineIn, orderType]);

  const [removeAsk, setRemoveAsk] = useState(null);

  const handleRemove = (l) => {
    setRemoveAsk({ item: l, onConfirm: () => onRemove(l) });
  };

  const handleDecrement = (l) => {
    if (l.quantity <= 1) {
      setRemoveAsk({ item: l, onConfirm: () => onRemove(l) });
    } else {
      onChange(l.id, -1);
    }
  };

  return (
    <section className="screen review-screen" aria-label="Review and confirm your order">
      <AppHeader step="cart" showClock motionEnabled={motionEnabled} setMotionEnabled={setMotionEnabled} />

      <div className="screen-content">
        <div className="review-head">
          <div className="review-head-left">
            <button className="review-back" onClick={onBack} aria-label="Back to menu">
              <ArrowLeft size={18} aria-hidden="true" />
              <span>Back to Menu</span>
            </button>
            <div className="review-order-type">
              <div className="segment-control segment-control--compact" role="radiogroup" aria-label="Order type" ref={segmentListRef}>
                <motion.span className="segment-indicator" aria-hidden="true" />
                <button
                  type="button"
                  className={`segment-button${isDineIn ? " is-active" : ""}`}
                  onClick={() => setOrderType("dine-in")}
                  aria-pressed={isDineIn}
                  whileTap={{ scale: 0.95 }}
                >
                  Dine-In
                </button>
                <button
                  type="button"
                  className={`segment-button${orderType === "take-out" ? " is-active" : ""}`}
                  onClick={() => { setOrderType("take-out"); setTableNumber(""); }}
                  aria-pressed={orderType === "take-out"}
                  whileTap={{ scale: 0.95 }}
                >
                  Take-out
                </button>
              </div>
              {isDineIn && (
                <label className="review-table-field">
                  <span>Table number (optional)</span>
                  <input
                    type="text"
                    value={tableNumber}
                    maxLength={3}
                    placeholder="T07"
                    autoCapitalize="characters"
                    autoComplete="off"
                    disabled={locked}
                    aria-invalid={!tableNumberValid}
                    onChange={(event) => setTableNumber(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3))}
                  />
                  <small>{tableNumberValid ? "Enter the table label if you are dining in." : "Use T followed by two digits, e.g. T07."}</small>
                </label>
              )}
              <div className="review-cart-info">
                <span className="review-count-badge">
                  <MotionNumberFlow value={itemCount} />
                  <span className="review-count-label">{itemCount === 1 ? "Item" : "Items"}</span>
                  <span className="review-count-separator">·</span>
                </span>
                <span className="review-total">
                  <MotionNumberFlow
                    value={total}
                    format={{ style: "currency", currency: "PHP", minimumFractionDigits: 2 }}
                  />
                </span>
              </div>
            </div>
          </div>
        </div>

        {unknown && (
          <div className="notice notice--warn" role="alert">
            <p>{message}</p>
          </div>
        )}

        <div className="review-items">
          {loading ? (
            <div className="review-skeleton-items" role="status" aria-label="Loading order review" aria-busy="true">
              {Array.from({ length: 3 }).map((_, i) => (
                <SkeletonReviewItem key={i} />
              ))}
            </div>
          ) : (
            <>
              {safeCart.length === 0 && <p className="review-empty">Your order is empty.</p>}
              <AnimatePresence>
                {safeCart.map((l) => (
                  <motion.div
                key={l.id}
                className="review-item"
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: 40, scale: 0.95 }}
                transition={{ duration: 0.2 }}
              >
                <div className="review-item-top">
                  <div className="review-item-thumb" data-category={l.category || "all"}>
                    <ProductImage item={l} size={48} />
                  </div>
                  <div className="review-item-info">
                    <h3 className="review-item-name">{l.name}</h3>
                    <span className="review-item-price">
                      <MotionNumberFlow
                        value={l.price * l.quantity}
                        format={{ style: "currency", currency: "PHP", minimumFractionDigits: 2 }}
                      />
                    </span>
                  </div>
                  <button
                    className="review-item-remove"
                    disabled={locked}
                    onClick={() => handleRemove(l)}
                    aria-label={`Remove ${l.name}`}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
                <div className="review-item-bottom">
                  <span className="review-item-qty-label">Quantity</span>
                  <div className="review-item-stepper">
                    <QuantityStepper
                      value={l.quantity}
                      label={` of ${l.name}`}
                      minusDisabled={locked}
                      plusDisabled={locked || l.quantity >= avail(l.id)}
                      onMinus={() => handleDecrement(l)}
                      onPlus={() => onChange(l.id, +1)}
                      reducedMotion={reducedMotion}
                    />
                  </div>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
            </>
          )}
        </div>
      </div>

      <div className="review-bill-dock">
        {loading ? (
          <div className="review-skeleton-bill" role="status" aria-label="Loading order review" aria-busy="true">
            <SkeletonReviewBill />
          </div>
        ) : (
          <div className="review-bill">
            <div className="review-bill-label">Ticket Summary</div>
            <div className="review-bill-total">
              <span>Total Due</span>
              <span>
                <MotionNumberFlow
                  value={total}
                  format={{ style: "currency", currency: "PHP", minimumFractionDigits: 2 }}
                />
              </span>
            </div>
          </div>
        )}
      </div>

      <footer className="review-footer">
        <button
          className="review-btn-submit"
          disabled={!canSubmit}
          onClick={unknown ? onCheckOrder : onPlaceOrder}
          whileTap={{ scale: 0.95 }}
        >
          {submitting ? (
            <>
              <Loader2 size={18} className="spin" aria-hidden="true" />
              <span>Submitting Order to Kitchen…</span>
            </>
          ) : checking ? (
            <>
              <RefreshCw size={18} className="spin" aria-hidden="true" />
              <span>Checking order…</span>
            </>
          ) : unknown ? (
            <>
              <RefreshCw size={18} aria-hidden="true" />
              <span>Check order</span>
            </>
          ) : (
            <>
              <ArrowRight size={18} className="submit-icon" aria-hidden="true" />
              <span>Submit Order <span className="submit-meta">• Pay at Cashier</span></span>
            </>
          )}
        </button>
        <button className="review-btn-help" type="button" onClick={onHelp}>
          Need assistance? Tap for staff
        </button>
      </footer>

      {removeAsk && (
        <RemovalConfirmDialog
          open
          item={removeAsk.item}
          onCancel={() => setRemoveAsk(null)}
          onConfirm={() => { removeAsk.onConfirm(); setRemoveAsk(null); }}
        />
      )}
    </section>
  );
}
