import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Toaster } from "sonner";
import { Check } from "lucide-react";
import ConfirmDialog from "./components/ConfirmDialog.jsx";
import CenteredConfirmDialog from "./components/CenteredConfirmDialog.jsx";
import { useMenu } from "./hooks/useMenu.js";
import { useSubmitOrder } from "./hooks/useSubmitOrder.js";
import { useToast } from "./hooks/useToast.js";
import { getPendingCount, getRejectedCount, onPendingSync, Orders } from "./lib/api.js";
import { KIOSK_CONFIRM_RETURN_MS, KIOSK_IDLE_TIMEOUT_MS, KIOSK_IDLE_WARNING_MS } from "./lib/config.js";
import { availableQuantity } from "./lib/inventory.js";
import { STATUS } from "./lib/orderAttempt.js";
import { AttractScreen, ConfirmScreen } from "./screens/FlowScreens.jsx";
import MenuScreen from "./screens/MenuScreen.jsx";
import OrderConfirmScreen from "./screens/OrderConfirmScreen.jsx";
import ReviewConfirmScreen from "./screens/ReviewConfirmScreen.jsx";

export default function KioskApp() {
  const { data, error: menuError, loading: menuLoading, refetch: refetchMenu } = useMenu();
  const { attempt, submit, reset, confirmRecovered, isSubmitting } = useSubmitOrder();
  const { show } = useToast();
  const [queueCounts, setQueueCounts] = useState(() => ({
    pending: getPendingCount(),
    rejected: getRejectedCount()
  }));

  useEffect(() => {
    const refreshQueueCounts = () => {
      setQueueCounts({ pending: getPendingCount(), rejected: getRejectedCount() });
    };
    const unsubscribe = onPendingSync(refreshQueueCounts);
    refreshQueueCounts();
    return unsubscribe;
  }, []);

  const [motionEnabled, setMotionEnabled] = useState(() => {
    const saved = localStorage.getItem("crispy-haven.motion-enabled");
    return saved === null ? true : saved === "true";
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-motion", motionEnabled ? "on" : "off");
    localStorage.setItem("crispy-haven.motion-enabled", String(motionEnabled));
  }, [motionEnabled]);

  const [screen, setScreen] = useState(
    attempt.status === STATUS.CONFIRMED ? "confirm"
      : attempt.status === STATUS.UNKNOWN ? "review"
      : "menu"
  );
  const [orderType, setOrderType] = useState(attempt.orderType || "dine-in");
  const [tableNumber, setTableNumber] = useState(attempt.tableNumber || "");

  const menu = data ? data.menu : null;
  const unknown = attempt.status === STATUS.UNKNOWN;
  const locked = isSubmitting || unknown;
  // Defensive: attempt.lines may be corrupted in sessionStorage; always treat as array.
  const lines = Array.isArray(attempt.lines) ? attempt.lines : [];
  const [cart, setCart] = useState(attempt.status === STATUS.UNKNOWN ? lines : []);
  const [checking, setChecking] = useState(false);
  const [ask, setAsk] = useState(null);
  const [confirmOrder, setConfirmOrder] = useState(null);
  const [idleWarning, setIdleWarning] = useState(false);
  const idleTimer = useRef(null);
  const idleWarningTimer = useRef(null);
  const avail = useMemo(() => {
    const m = new Map((menu || []).map((item) => [item.id, item]));
    return (id) => availableQuantity(m.get(id));
  }, [menu]);

  const confirmedItems = lines.reduce((s, l) => s + l.quantity, 0);
  const confirmedTotal = lines.reduce((s, l) => s + l.quantity * l.price, 0);

  useEffect(() => {
    if (!menu || locked) return;
    const next = cart.filter((l) => avail(l.id) > 0).map((l) => ({ ...l, quantity: Math.min(l.quantity, avail(l.id)) }));
    const changed = next.length !== cart.length || next.some((l, i) => l.id !== cart[i]?.id || l.quantity !== cart[i]?.quantity);
    if (changed) {
      setCart(next);
      if (next.length < cart.length) {
        show("Some items just sold out and were removed from your order.", "danger");
      }
    }
  }, [menu, avail, locked, cart, show]);

  useEffect(() => {
    if (attempt.status === STATUS.CONFIRMED) { setCart([]); setScreen("confirm"); }
    if (attempt.status === STATUS.REJECTED) {
      if (lines.length) setCart(lines);
      setScreen("review");
      show(attempt.error, "danger");
    }
  }, [attempt.status, attempt.error, show, lines]);

  useEffect(() => {
    if (screen !== "confirm" || attempt.status !== STATUS.CONFIRMED || !attempt.order) return;
    if (attempt.order.isQueued) return; // don't auto-reset queued orders — user starts a new order manually
    const timer = setTimeout(() => {
      reset();
      setCart([]);
      setOrderType(null);
      setTableNumber("");
      setScreen("attract");
    }, KIOSK_CONFIRM_RETURN_MS);
    return () => clearTimeout(timer);
  }, [screen, attempt.status, attempt.order, reset]);

  const resetToAttract = useCallback(() => {
    reset();
    setCart([]);
    setOrderType(null);
    setTableNumber("");
    setIdleWarning(false);
    setScreen("attract");
  }, [reset]);

  const armIdleTimeout = useCallback(() => {
    clearTimeout(idleTimer.current);
    clearTimeout(idleWarningTimer.current);
    setIdleWarning(false);
    if (screen === "attract" || isSubmitting || unknown) return;
    idleTimer.current = setTimeout(() => {
      setIdleWarning(true);
      idleWarningTimer.current = setTimeout(() => {
        if (!isSubmitting && !unknown) resetToAttract();
      }, KIOSK_IDLE_WARNING_MS);
    }, KIOSK_IDLE_TIMEOUT_MS);
  }, [isSubmitting, resetToAttract, screen, unknown]);

  useEffect(() => {
    const activity = () => armIdleTimeout();
    window.addEventListener("pointerdown", activity);
    window.addEventListener("keydown", activity);
    armIdleTimeout();
    return () => {
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
      clearTimeout(idleTimer.current);
      clearTimeout(idleWarningTimer.current);
    };
  }, [armIdleTimeout]);

  const addToCart = (s, max) => setCart((prev) => {
    const qtyToAdd = s.qty || s.quantity || 1;
    const line = prev.find((l) => l.id === s.id);
    return line
      ? prev.map((l) => (l === line ? { ...l, quantity: Math.min(l.quantity + qtyToAdd, max) } : l))
      : [...prev, { id: s.id, name: s.name, price: s.price, quantity: qtyToAdd, category: s.category, image: s.image }];
  });
  const changeQty = (id, d) => setCart((prev) => prev.flatMap((l) => {
    if (l.id !== id) return [l];
    const q = l.quantity + d;
    return q <= 0 ? [] : q > avail(id) ? [l] : [{ ...l, quantity: q }];
  }));
  const newOrder = () => { reset(); setCart([]); setOrderType(null); setTableNumber(""); setScreen("attract"); };

  const handleCheckOrder = useCallback(async () => {
    if (!attempt || attempt.status !== STATUS.UNKNOWN) return;
    setChecking(true);
    try {
      const result = await Orders.create(
        {
          orderType: attempt.orderType,
          clientRef: attempt.clientRef,
          tableNumber: attempt.tableNumber || null,
          items: (Array.isArray(attempt.lines) ? attempt.lines : []).map(({ id, quantity }) => ({ id, quantity })),
        },
        undefined
      );
      if (!result?.orderId) throw new Error("The order system did not return an order number.");
      confirmRecovered(result);
      setScreen("confirm");
    } catch (error) {
      show(error?.message || "We couldn’t check the order status right now.", "danger");
    } finally {
      setChecking(false);
    }
  }, [attempt, confirmRecovered, show]);

  return (
    <div className="kiosk">
      {(queueCounts.pending > 0 || queueCounts.rejected > 0) && (
        <div
          className={`kiosk-queue-notice${queueCounts.rejected > 0 ? " kiosk-queue-notice--rejected" : ""}`}
          role={queueCounts.rejected > 0 ? "alert" : "status"}
        >
          {queueCounts.rejected > 0
            ? `Attention: ${queueCounts.rejected} offline order(s) were rejected by the server. Ask staff for help; do not assume these orders were placed.`
            : `${queueCounts.pending} offline order(s) are waiting for server confirmation. They have not been accepted by ERPNext yet.`}
        </div>
      )}
      <MotionConfig reducedMotion={motionEnabled ? "user" : "always"}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={screen} className="kiosk-screen-transition" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.24, ease: "easeOut" }}>
            {screen === "attract" && <AttractScreen onStart={() => setScreen("menu")} motionEnabled={motionEnabled} setMotionEnabled={setMotionEnabled} />}
            {screen === "menu" && (
              <MenuScreen menu={menu} categories={data ? data.categories : []} error={menuError} loading={menuLoading} cart={cart}
                orderType={orderType} tableNumber={tableNumber}
                onAdd={addToCart} onViewCart={() => setScreen("review")} onRetryMenu={refetchMenu}
                onCancelOrder={() => setAsk({
                  title: "Cancel order?", message: "Remove all items from your order?", confirmLabel: "Cancel order", cancelLabel: "Keep order",
                  run: () => setCart([])
                })}
                motionEnabled={motionEnabled} setMotionEnabled={setMotionEnabled} />
            )}
            {screen === "review" && (
              <ReviewConfirmScreen cart={cart} avail={avail} locked={locked} submitting={isSubmitting} unknown={unknown} checking={checking} message={attempt.error}
                orderType={orderType} tableNumber={tableNumber}
                onChange={changeQty} onBack={() => setScreen("menu")}
                onRemove={(l) => setCart((p) => p.filter((x) => x.id !== l.id))}
                onPlaceOrder={() => setConfirmOrder({ run: () => submit(cart, orderType, tableNumber) })}
                onCheckOrder={handleCheckOrder}
                onHelp={() => show("Please ask a staff member at the counter for assistance.", "info")}
                setOrderType={setOrderType} setTableNumber={setTableNumber}
                motionEnabled={motionEnabled} setMotionEnabled={setMotionEnabled} />
            )}
            {screen === "confirm" && attempt.order && (
              attempt.order.isQueued ? (
                <OrderConfirmScreen
                  result={attempt.order}
                  orderType={attempt.orderType}
                  tableNumber={attempt.tableNumber}
                  itemCount={confirmedItems}
                  total={confirmedTotal}
                  onNewOrder={newOrder}
                  isQueued={true}
                />
              ) : (
                <ConfirmScreen orderId={attempt.order.orderId} displayOrderNumber={attempt.order.displayOrderNumber} orderType={attempt.orderType} tableNumber={attempt.tableNumber} total={attempt.order.total ?? confirmedTotal} itemsCount={confirmedItems} onNewOrder={newOrder} motionEnabled={motionEnabled} setMotionEnabled={setMotionEnabled} />
              )
            )}
          </motion.div>
        </AnimatePresence>
      </MotionConfig>

      <ConfirmDialog open={!!ask} {...(ask || {})}
        onCancel={() => setAsk(null)} onConfirm={() => { ask.run(); setAsk(null); }} />
      <CenteredConfirmDialog open={!!confirmOrder} icon={Check} title="Place order?" message="Submit this order to the kitchen?" confirmLabel="Place order" cancelLabel="Cancel" onCancel={() => setConfirmOrder(null)} onConfirm={() => { confirmOrder.run(); setConfirmOrder(null); }} />
      <CenteredConfirmDialog
        open={idleWarning}
        title="Still there?"
        message="Your order will reset soon if there is no activity."
        confirmLabel="Continue ordering"
        cancelLabel="Start over"
        onCancel={resetToAttract}
        onConfirm={armIdleTimeout}
      />
      <Toaster position="top-center" richColors closeButton />
    </div>
  );
}
