import { useState, useEffect, useRef } from "react";
import { ArrowRight, Check, Plus, ShoppingBasket } from "lucide-react";
import { motion, useAnimation, AnimatePresence } from "motion/react";
import { MotionNumberFlow } from "./MotionNumberFlow.jsx";
import AppHeader from "./AppHeader.jsx";
import { useReducedMotion } from "../hooks/useReducedMotion.js";
import { peso } from "../lib/format.js";
import { CategoryIcon } from "./CategoryIcon.jsx";

const LOW = 5;

function ProductCard({ p, selected, onPick, onAdd, avail, reducedMotion }) {
  const out = !p.inStock;
  const low = !out && p.qtyAvailable <= LOW;
  const [added, setAdded] = useState(false);
  const timerRef = useRef(null);

  const handleAdd = (e) => {
    e.stopPropagation();
    if (out) return;
    onAdd(p, avail(p.id));
    setAdded(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setAdded(false);
    }, 1100);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <motion.div
      className={`product-card${selected ? " is-selected" : ""}${added ? " is-added" : ""}${out ? " is-out" : ""}`}
      onClick={() => !out && onPick(p)}
      role="button"
      tabIndex={out ? -1 : 0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (!out) onPick(p);
        }
      }}
      whileTap={
        reducedMotion
          ? undefined
          : { scale: [0.98, 1.02], boxShadow: "0 10px 28px rgba(11, 11, 11, 0.14)" }
      }
      whileHover={
        reducedMotion
          ? undefined
          : { scale: 1.02, y: -3 }
      }
      animate={{ scale: 1, boxShadow: "0 2px 8px rgba(11, 11, 11, 0.04)" }}
    >
      <div className="product-image" data-category={p.category} role="img" aria-label={p.name}>
        {p.image ? (
          <img src={p.image} alt={p.name} className="product-img" loading="lazy" />
        ) : (
          <CategoryIcon id={p.category} size={40} />
        )}
      </div>

      <div className="product-info">
        <div className="product-name-row">
          <h3>{p.name}</h3>
          <span className="price">{peso(p.price)}</span>
        </div>
        <p className="product-desc">{p.desc}</p>
      </div>

      <div className="product-action-wrap">
        <motion.button
          type="button"
          className={`add-btn${added ? " added" : ""}`}
          disabled={out}
          onClick={handleAdd}
          aria-label={`Add ${p.name} to order`}
          whileTap={reducedMotion ? undefined : { scale: 0.95 }}
          animate={
            reducedMotion
              ? undefined
              : added
              ? { scale: [1, 1.05, 1], transition: { duration: 0.22, ease: "easeOut" } }
              : { scale: 1 }
          }
        >
          {added ? (
            <>
              <Check size={18} className="stroke-[2.5]" aria-hidden="true" />
              <span className="add-text font-bold">Added!</span>
            </>
          ) : (
            <>
              <Plus size={18} className="stroke-[2.5]" aria-hidden="true" />
              <span className="add-text">Add to Order</span>
              <span className="add-price">· {peso(p.price)}</span>
            </>
          )}
        </motion.button>
      </div>

      {out && <span className="stock-badge">Out of stock</span>}
      {low && <span className="stock-badge stock-badge--low">Only {p.qtyAvailable} left</span>}
    </motion.div>
  );
}

export default function MenuScreen({
  menu,
  categories,
  error,
  cart,
  orderType,
  tableNumber,
  onAdd,
  onViewCart,
  onCancelOrder,
  motionEnabled,
  setMotionEnabled
}) {
  const [reducedMotion] = useReducedMotion();
  const [active, setActive] = useState("all");
  const [sel, setSel] = useState(null);
  const [addingItem, setAddingItem] = useState(null);
  const cartAnim = useAnimation();
  const badgeAnim = useAnimation();
  const qtyAnim = useAnimation();
  const justMounted = useRef(true);

  const items = menu || [];
  const avail = (id) => (items.find((p) => p.id === id) || {}).qtyAvailable || 0;
  const selection = sel && avail(sel.id) > 0 ? { ...sel, qty: Math.min(sel.qty, avail(sel.id)) } : null;
  const shown = active === "all" ? items : items.filter((p) => p.category === active);
  const count = cart.reduce((s, l) => s + (l.quantity || 0), 0);
  const total = cart.reduce((s, l) => s + (l.quantity || 0) * (l.price || 0), 0);

  const handleItemAdded = (item, maxQty) => {
    onAdd({ ...item, qty: 1 }, maxQty);
    setAddingItem(null);
    setSel(null);
  };

  const handleAddToOrder = () => {
    if (!addingItem) return;
    onAdd({ ...addingItem, qty: addingItem.qty }, avail(addingItem.id));
    setAddingItem(null);
    setSel(null);
    setTimeout(() => {
      if (!motionEnabled) return;
      cartAnim.start({ scale: [1, 1.25, 0.95, 1] }, { duration: 0.5 });
      badgeAnim.start({ scale: [1, 1.25, 0.95, 1] }, { duration: 0.5 });
    }, 0);
  };

  const incrementAddQty = () => {
    if (!addingItem) return;
    setAddingItem((prev) =>
      prev ? { ...prev, qty: Math.min(prev.qty + 1, avail(prev.id)) } : null
    );
  };

  const decrementAddQty = () => {
    if (!addingItem) return;
    setAddingItem((prev) =>
      prev ? { ...prev, qty: Math.max(prev.qty - 1, 1) } : null
    );
  };

  useEffect(() => {
    if (justMounted.current) {
      justMounted.current = false;
      return;
    }
    if (!motionEnabled) return;
    cartAnim.start({ scale: [1, 1.25, 0.95, 1] }, { duration: 0.5 });
    badgeAnim.start({ scale: [1, 1.25, 0.95, 1] }, { duration: 0.5 });
  }, [cart, motionEnabled]);

  useEffect(() => {
    if (!addingItem || !motionEnabled) return;
    qtyAnim.start({ scale: [1, 1.1, 1] }, { duration: 0.2 });
  }, [addingItem?.qty, motionEnabled]);

  return (
    <section className="screen menu-screen" aria-label="Menu">
      <AppHeader tagline="Fresh meals. Great taste." step="cart" motionEnabled={motionEnabled} setMotionEnabled={setMotionEnabled} />

      <div className="screen-content">
        {error && (
          <div className="error-panel" role="alert">
            {error}
          </div>
        )}

        <nav className="category-ribbon" aria-label="Menu categories">
          <div className="category-track">
            <button
              type="button"
              className={`cat-pill${active === "all" ? " is-active" : ""}`}
              onClick={() => setActive("all")}
              whileTap={reducedMotion ? undefined : { scale: 0.95 }}
            >
              <span>All</span>
            </button>
            {(categories || []).map((c) => (
              <button
                type="button"
                key={c.id}
                className={`cat-pill${active === c.id ? " is-active" : ""}`}
                onClick={() => setActive(c.id)}
                whileTap={reducedMotion ? undefined : { scale: 0.95 }}
              >
                <CategoryIcon id={c.id} size={18} />
                <span>{c.label}</span>
              </button>
            ))}
          </div>
        </nav>

        <div className="menu-layout">
          <div className="kitchen-status-banner">
            <div className="kitchen-status-indicator">
              <span className="kitchen-ping-wrap">
                <span className="kitchen-ping-pulse" />
                <span className="kitchen-ping-dot" />
              </span>
              <span className="kitchen-status-text">Fryers running hot • Fresh batch ready</span>
            </div>
            <span className="kitchen-status-tag">Crispy Prime</span>
          </div>

          <div className="menu-grid" aria-live="polite">
            {!menu && (
              <p className="empty">{error ? "The menu isn't available right now. Retrying…" : "Loading menu…"}</p>
            )}
            {menu && !shown.length && <p className="empty">Nothing here right now.</p>}
            {shown.map((p) => (
              <ProductCard
                key={p.id}
                p={p}
                selected={selection && selection.id === p.id}
                onPick={(prod) => {
                  if (sel?.id === prod.id) {
                    setSel(null);
                    setAddingItem(null);
                    return;
                  }
                  setSel({ id: prod.id, name: prod.name, price: prod.price, qty: 1 });
                  setAddingItem({ id: prod.id, name: prod.name, price: prod.price, qty: 1 });
                }}
                onAdd={handleItemAdded}
                avail={avail}
                reducedMotion={reducedMotion}
              />
            ))}
          </div>
        </div>
      </div>

      {cart.length > 0 || addingItem ? (
        <AnimatePresence>
          <motion.div
            key="cart-dock-wrapper"
            initial={{ opacity: 0, y: 44 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 44 }}
            transition={{ type: "spring", stiffness: 300, damping: 28 }}
            className="cart-dock-wrapper"
            role="region"
            aria-label="Cart summary"
          >
            {addingItem ? (
              <motion.div
                key="cart-dock-add-mode"
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ duration: 0.15 }}
                className="cart-dock-container cart-dock-container--add"
              >
                <div className="cart-dock-left add-mode-left">
                  <div className="add-mode-stepper">
                    <button
                      type="button"
                      onClick={decrementAddQty}
                      disabled={addingItem.qty <= 1}
                      aria-label="Decrease quantity"
                      whileTap={reducedMotion ? undefined : { scale: 0.9 }}
                    >
                      −
                    </button>
                    <motion.output
                      animate={qtyAnim}
                      aria-live="polite"
                      key={addingItem.qty}
                    >
                      {addingItem.qty}
                    </motion.output>
                    <button
                      type="button"
                      onClick={incrementAddQty}
                      disabled={addingItem.qty >= avail(addingItem.id)}
                      aria-label="Increase quantity"
                      whileTap={reducedMotion ? undefined : { scale: 0.9 }}
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="cart-dock-label add-mode-total-wrap">
                  <span className="add-mode-total-label">Total</span>
                  <span className="add-mode-total">
                    <MotionNumberFlow
                      value={addingItem.price * addingItem.qty}
                      format={{ style: "currency", currency: "PHP", minimumFractionDigits: 2 }}
                    />
                  </span>
                </div>
                <button
                  type="button"
                  className={`cart-dock-btn add-mode-btn`}
                  onClick={handleAddToOrder}
                  whileTap={reducedMotion ? undefined : { scale: 0.95 }}
                  aria-label={`Add {addingItem.qty} × {addingItem.name} to order`}
                >
                  <Plus size={16} className="stroke-[2.5]" aria-hidden="true" />
                  <span>Add to Order</span>
                </button>
              </motion.div>
            ) : (
              <motion.div
                key="cart-dock-normal"
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ duration: 0.15 }}
                className="cart-dock-container"
              >
                <div className="cart-dock-left">
                  <motion.div className="cart-dock-icon-box" animate={cartAnim} initial={{ scale: 1 }}>
                    <ShoppingBasket size={22} aria-hidden="true" />
                    {count > 0 && (
                      <motion.span className="cart-dock-badge" animate={badgeAnim} initial={{ scale: 1 }} key={count}>
                        <MotionNumberFlow value={count} />
                      </motion.span>
                    )}
                  </motion.div>
                  <div className="cart-dock-label">
                    <span className="cart-dock-items">
                      <MotionNumberFlow value={count} /> {count === 1 ? "item" : "items"} in tray
                    </span>
                    <span className="cart-dock-total">
                      <MotionNumberFlow
                        value={total}
                        format={{ style: "currency", currency: "PHP", minimumFractionDigits: 2 }}
                      />
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="cart-dock-btn"
                  onClick={() => { setAddingItem(null); onViewCart(); }}
                  disabled={cart.length === 0}
                  whileTap={reducedMotion ? undefined : { scale: 0.95 }}
                  aria-label={`Review order: ${count} items, ${peso(total)}`}
                >
                  <span>Review Order</span>
                  <ArrowRight size={16} className="cart-dock-arrow" aria-hidden="true" />
                </button>
              </motion.div>
            )}
          </motion.div>
        </AnimatePresence>
      ) : null}
    </section>
  );
}
