import { useState, useEffect, useRef, useCallback } from "react";
import { ArrowRight, Check, Plus, ShoppingBasket } from "lucide-react";
import { motion, AnimatePresence, useAnimation } from "motion/react";
import { MotionNumberFlow } from "../components/MotionNumberFlow.jsx";
import AppHeader from "../components/AppHeader.jsx";
import { useReducedMotion } from "../hooks/useReducedMotion.js";
import { peso } from "../lib/format.js";
import { availableQuantity } from "../lib/inventory.js";
import { CategoryIcon } from "../components/CategoryIcon.jsx";
import { SkeletonCategoryChip } from "../components/Skeleton.jsx";
import { ProductImage } from "../components/ProductImage.jsx";
import { SkeletonMenuCard } from "../components/Skeleton.jsx";

const LOW = 5;

function ProductCard({ p, selected, onPick, onAdd, avail, reducedMotion, motionEnabled }) {
  const out = !p.inStock;
  const low = !out && p.qtyAvailable !== null && p.qtyAvailable !== undefined
    && Number.isFinite(Number(p.qtyAvailable)) && Number(p.qtyAvailable) <= LOW;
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

  const handlePick = () => {
    if (out) return;
    onPick(p);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <div
      className={`product-card${selected ? " is-selected" : ""}${added ? " is-added" : ""}${out ? " is-out" : ""}`}
      onClick={handlePick}
      role="button"
      tabIndex={out ? -1 : 0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handlePick();
        }
      }}
    >
      <div className="product-image" data-category={p.category}>
        <ProductImage item={p} size={40} />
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
          whileTap={motionEnabled ? { scale: 0.95 } : undefined}
          animate={
            motionEnabled
              ? added
                ? { scale: [1, 1.05, 1], transition: { duration: 0.22, ease: "easeOut" } }
                : { scale: 1 }
              : undefined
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
    </div>
  );
}

export default function MenuScreen({
  menu,
  loading,
  categories,
  error,
  cart,
  orderType,
  tableNumber,
  onAdd,
  onViewCart,
  onCancelOrder,
  onRetryMenu,
  motionEnabled,
  setMotionEnabled
}) {
  const [reducedMotion] = useReducedMotion();
  const [active, setActive] = useState("all");
  const [sel, setSel] = useState(null);
  const [addingItem, setAddingItem] = useState(null);
  const qtyAnim = useAnimation();
  const [cartPulse, setCartPulse] = useState(0);
  const [dockedAtTop, setDockedAtTop] = useState(false);
  const screenContentRef = useRef(null);
  const menuMainRef = useRef(null);
  const sentinelRef = useRef(null);
  const addingItemQty = addingItem?.qty;
  const items = menu || [];

  const triggerPulse = useCallback(() => {
    if (!motionEnabled) return;
    setCartPulse((p) => p + 1);
  }, [motionEnabled]);

  useEffect(() => {
    if (!motionEnabled || addingItemQty == null) return;
    qtyAnim.start({ scale: [1, 1.15, 1] }, { duration: 0.25 });
  }, [motionEnabled, addingItemQty, qtyAnim]);

  // Measure the real header height so the docked-at-top state sits just below
  // the page header without magic offsets. Re-measured on resize.
  useEffect(() => {
    const updateHeaderHeight = () => {
      const header = document.querySelector(".app-header");
      if (header) {
        document.documentElement.style.setProperty(
          "--kiosk-header-height",
          `${header.getBoundingClientRect().height}px`
        );
      }
    };
    updateHeaderHeight();
    window.addEventListener("resize", updateHeaderHeight);
    return () => window.removeEventListener("resize", updateHeaderHeight);
  }, []);

  // Detect end-of-menu by observing the bottom sentinel against the actual
  // scroll container (.screen-content on mobile, .menu-main on desktop).
  useEffect(() => {
    const target = sentinelRef.current;
    if (!target) return;

    const desktopQuery = window.matchMedia("(min-width: 900px)");

    let observer;

    const observeSentinel = () => {
      observer?.disconnect();

      const root = desktopQuery.matches ? menuMainRef.current : screenContentRef.current;

      if (!root) return;

      observer = new IntersectionObserver(
        (entries) => {
          setDockedAtTop(entries[0].isIntersecting);
        },
        { root, rootMargin: "0px", threshold: 0 }
      );

      observer.observe(target);
    };

    observeSentinel();
    desktopQuery.addEventListener("change", observeSentinel);

    return () => {
      observer?.disconnect();
      desktopQuery.removeEventListener("change", observeSentinel);
    };
  }, []);

  const avail = (id) => availableQuantity(items.find((item) => item.id === id));
  const selection = sel && avail(sel.id) > 0 ? { ...sel, qty: Math.min(sel.qty, avail(sel.id)) } : null;
  const shown = active === "all" ? items : items.filter((p) => p.category === active);
  const count = cart.reduce((s, l) => s + (l.quantity || 0), 0);
  const total = cart.reduce((s, l) => s + (l.quantity || 0) * (l.price || 0), 0);

  const handleItemAdded = (item, maxQty) => {
    onAdd({ ...item, qty: 1 }, maxQty);
    setAddingItem(null);
    setSel(null);
    triggerPulse();
  };

  const handleAddToOrder = () => {
    if (!addingItem) return;
    onAdd({ ...addingItem, qty: addingItem.qty }, avail(addingItem.id));
    setAddingItem(null);
    setSel(null);
    triggerPulse();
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

  return (
    <section className="screen menu-screen" aria-label="Menu">
      <AppHeader step="menu" showClock motionEnabled={motionEnabled} setMotionEnabled={setMotionEnabled} />

      <div className="screen-content" ref={screenContentRef}>
        {error && (
          <div className="error-panel" role="alert">
            <span>{error}</span>
            <button type="button" className="error-panel-retry" onClick={onRetryMenu}>Retry menu</button>
          </div>
        )}

        <nav className="category-ribbon" aria-label="Menu categories">
          <div className="category-track">
            {loading ? (
              <div className="category-skeleton-chips" role="status" aria-label="Loading categories" aria-busy="true">
                {Array.from({ length: 5 }).map((_, i) => (
                  <SkeletonCategoryChip key={i} />
                ))}
              </div>
            ) : (
              <>
                <motion.button
                  type="button"
                  className={`cat-pill${active === "all" ? " is-active" : ""}`}
                  onClick={() => setActive("all")}
                  whileTap={reducedMotion ? undefined : { scale: 0.95 }}
                >
                  <span>All</span>
                </motion.button>
                {(categories || []).map((c) => (
                  <motion.button
                    type="button"
                    key={c.id}
                    className={`cat-pill${active === c.id ? " is-active" : ""}`}
                    onClick={() => setActive(c.id)}
                    whileTap={reducedMotion ? undefined : { scale: 0.95 }}
                  >
                    <CategoryIcon id={c.id} size={18} thumbnail />
                    <span>{c.label}</span>
                  </motion.button>
                ))}
              </>
            )}
          </div>
        </nav>

        <div className="menu-layout">
          <nav className="category-sidebar" aria-label="Menu categories">
            <div className="category-list">
              {loading ? (
                <div className="category-skeleton-chips" role="status" aria-label="Loading categories" aria-busy="true">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <SkeletonCategoryChip key={i} />
                  ))}
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    className={`cat-sidebar-item${active === "all" ? " is-active" : ""}`}
                    onClick={() => setActive("all")}
                  >
                    <span>All</span>
                  </button>
                  {(categories || []).map((c) => (
                    <button
                      type="button"
                      key={c.id}
                      className={`cat-sidebar-item${active === c.id ? " is-active" : ""}`}
                      onClick={() => setActive(c.id)}
                    >
                      <CategoryIcon id={c.id} size="24" thumbnail />
                      <span>{c.label}</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          </nav>

          <div className={`menu-main${dockedAtTop ? " docked-top" : ""}`} ref={menuMainRef}>
            <div className="kitchen-status-banner">
            <div className="kitchen-status-indicator">
              <span className="kitchen-ping-wrap">
                <span className="kitchen-ping-pulse" />
                <span className="kitchen-ping-dot" />
              </span>
              <span className="kitchen-status-text">Fryers running hot • Fresh batch ready</span>
            </div>
            <span className="kitchen-status-tag">Crispy Haven</span>
          </div>

          <div className="menu-grid" aria-live="polite">
            {loading ? (
              <div className="menu-skeleton-list" role="status" aria-label="Loading menu" aria-busy="true">
                {Array.from({ length: 6 }).map((_, i) => (
                  <SkeletonMenuCard key={i} />
                ))}
              </div>
            ) : !menu && !error ? (
              <p className="empty">Loading menu…</p>
            ) : menu && !shown.length ? (
              <p className="empty">Nothing here right now.</p>
            ) : null}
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
                motionEnabled={motionEnabled}
              />
            ))}
            <div className="menu-sentinel" ref={sentinelRef} />
          </div>
        </div>
        </div>
      </div>

    {cart.length > 0 || addingItem ? (
      <AnimatePresence initial={motionEnabled}>
        <motion.div
          key="cart-dock-wrapper"
          initial={motionEnabled ? { opacity: 0, y: 44 } : false}
          animate={{ opacity: 1, y: 0 }}
          exit={motionEnabled ? { opacity: 0, y: 44 } : { opacity: 1, y: 0 }}
          transition={motionEnabled ? { type: "spring", stiffness: 300, damping: 28 } : { duration: 0 }}
          className={`cart-dock-wrapper${dockedAtTop ? " docked-top" : ""}`}
          data-docked={dockedAtTop ? "true" : "false"}
          role="region"
          aria-label="Cart summary"
        >
          {addingItem ? (
            <motion.div
              key="cart-dock-add-mode"
              initial={motionEnabled ? { opacity: 0, scale: 0.96 } : false}
              animate={{ opacity: 1, scale: 1 }}
              exit={motionEnabled ? { opacity: 0, scale: 0.96 } : { opacity: 1, scale: 1 }}
              transition={motionEnabled ? { duration: 0.15 } : { duration: 0 }}
              className="cart-dock-container cart-dock-container--add"
            >
              <div className="cart-dock-left add-mode-left">
                <div className="add-mode-stepper">
                  <motion.button
                    type="button"
                    onClick={decrementAddQty}
                    disabled={addingItem.qty <= 1}
                    aria-label="Decrease quantity"
                    whileTap={motionEnabled ? { scale: 0.9 } : undefined}
                  >
                    −
                  </motion.button>
                  <motion.output
                    animate={qtyAnim}
                    aria-live="polite"
                    key={addingItem.qty}
                  >
                    {addingItem.qty}
                  </motion.output>
                  <motion.button
                    type="button"
                    onClick={incrementAddQty}
                    disabled={addingItem.qty >= avail(addingItem.id)}
                    aria-label="Increase quantity"
                    whileTap={motionEnabled ? { scale: 0.9 } : undefined}
                  >
                    +
                  </motion.button>
                </div>
              </div>
              <div className="cart-dock-label add-mode-total-wrap">
                <span className="add-mode-item" title={addingItem.name}>{addingItem.qty} × {addingItem.name}</span>
                <span className="add-mode-total-label">Total</span>
                <span className="add-mode-total">
                  <MotionNumberFlow
                    value={addingItem.price * addingItem.qty}
                    format={{ style: "currency", currency: "PHP", minimumFractionDigits: 2 }}
                  />
                </span>
              </div>
              <motion.button
                type="button"
                className={`cart-dock-btn add-mode-btn`}
                onClick={handleAddToOrder}
                whileTap={motionEnabled ? { scale: 0.95 } : undefined}
                aria-label={`Add ${addingItem.qty} × ${addingItem.name} to order`}
              >
                <Plus size={16} className="stroke-[2.5]" aria-hidden="true" />
                <span>Add to Order</span>
              </motion.button>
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
                <div key={cartPulse} className="cart-dock-icon-box cart-pulse">
                  <ShoppingBasket size={22} aria-hidden="true" />
                  {count > 0 && (
                    <span className="cart-dock-badge cart-pulse" key={`${count}-${cartPulse}`}>
                      <MotionNumberFlow value={count} />
                    </span>
                  )}
                </div>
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
              <motion.button
                type="button"
                className="cart-dock-btn"
                onClick={() => { setAddingItem(null); onViewCart(); }}
                disabled={cart.length === 0}
                whileTap={motionEnabled ? { scale: 0.95 } : undefined}
                aria-label={`Review order: ${count} items, ${peso(total)}`}
              >
                <span>Review Order</span>
                <ArrowRight size={16} className="cart-dock-arrow" aria-hidden="true" />
              </motion.button>
            </motion.div>
          )}
        </motion.div>
      </AnimatePresence>
    ) : null}
    </section>
  );
}
