import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "motion/react";
import { Status } from "../../lib/api.js";
import { POLL_MS, STATUS_MAX_PER_COLUMN } from "../../lib/config.js";
import {
  groupStatusOrders,
  limitOrders,
  shouldShowEmptyBoard,
} from "../../lib/statusBoard.js";
import { clockTime } from "../../lib/format.js";
import "./status.css";

const COLUMNS = [
  { key: "payment", title: "Payment", subtitle: "Awaiting payment", empty: "No orders waiting for payment" },
  { key: "preparing", title: "Preparing", subtitle: "In the kitchen", empty: "Nothing in the kitchen right now" },
  { key: "ready", title: "Ready", subtitle: "Ready for pick-up", empty: "Orders will appear here when ready" }
];

const TYPE_LABEL = { "dine-in": "Dine-in", "take-out": "Take-out" };
const OrderChip = memo(function OrderChip({ order, col, fresh }) {
  const numberRef = useRef(null);
  const type = TYPE_LABEL[order.orderType] || "Order";

  useLayoutEffect(() => {
    const number = numberRef.current;
    const card = number?.parentElement;
    if (!number || !card) return undefined;

    const fitNumber = () => {
      number.style.fontSize = "";
      const availableWidth = number.clientWidth;
      const textWidth = number.scrollWidth;
      if (textWidth > availableWidth && availableWidth > 0) {
        const baseSize = Number.parseFloat(window.getComputedStyle(number).fontSize);
        number.style.fontSize = `${baseSize * availableWidth / textWidth}px`;
      }
    };

    const observer = new ResizeObserver(fitNumber);
    observer.observe(card);
    fitNumber();
    return () => observer.disconnect();
  }, [order.id]);

  return (
    <motion.li
      layout
      layoutId={`order-${order.id}`}
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.72 }}
      transition={{ type: "spring", stiffness: 380, damping: 34 }}
      className={`status-order status-order--${col.key} ${fresh ? "chip-arrive" : ""}`}
    >
      <span ref={numberRef} className="status-order-number">#{order.displayOrderNumber}</span>
      <span className="status-order-type">{type}</span>
    </motion.li>
  );
});

function Column({ col, orders, loading, freshIds, expanded, onToggle }) {
  const limited = limitOrders(orders, STATUS_MAX_PER_COLUMN);
  const items = expanded ? orders : limited.items;
  const more = expanded ? 0 : limited.more;
  const canCollapse = expanded && orders.length > STATUS_MAX_PER_COLUMN;
  const headingId = `status-${col.key}`;
  return (
    <motion.section
      layout
      initial={{ opacity: 0, scale: 0.94, flexGrow: 0 }}
      animate={{ opacity: 1, scale: 1, flexGrow: 1 }}
      exit={{ opacity: 0, scale: 0.82, flexGrow: 0 }}
      transition={{
        layout: { type: "spring", stiffness: 280, damping: 30 },
        opacity: { duration: 0.2 },
        scale: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
        flexGrow: { duration: 0.32, ease: [0.22, 1, 0.36, 1] },
      }}
      aria-labelledby={headingId}
      className={`status-column status-column--${col.key}`}
      style={{ flexBasis: 0, flexShrink: 1 }}
    >
      <header className="status-column-header">
        <div className="status-column-head-left">
          <h2 id={headingId} className="status-column-title">{col.title}</h2>
          <span className="status-column-count" aria-label={`${orders.length} orders`}>
            {orders.length}
          </span>
        </div>
        <span className="status-column-subtitle">{col.subtitle}</span>
      </header>
      <div className="status-column-body">
        {loading ? (
          <ul className="status-order-grid" aria-hidden="true">
            {Array.from({ length: 4 }).map((_, index) => (
              <li key={index} className="status-order-skeleton" />
            ))}
          </ul>
        ) : items.length ? (
          <ul className="status-order-grid">
            {items.map((order) => (
              <OrderChip key={order.id} order={order} col={col} fresh={freshIds.has(order.id)} />
            ))}
            {(more > 0 || canCollapse) && (
              <li className="status-order-more">
                <button type="button" onClick={onToggle}>
                  {canCollapse ? "Show fewer" : `+ ${more} more`}
                </button>
              </li>
            )}
          </ul>
        ) : (
          <p className="status-empty">{col.empty}</p>
        )}
      </div>
    </motion.section>
  );
}

export default function StatusApp() {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [freshIds, setFreshIds] = useState(() => new Set());
  const [announcement, setAnnouncement] = useState("");
  const now = new Date();
  const lastKey = useRef("");
  const updatedAt = useRef(null);
  const readyIds = useRef(null);
  const freshTimer = useRef();
  const [expandedColumns, setExpandedColumns] = useState(new Set());

  useEffect(() => {
    let active = true;
    let refreshing = false;
    const ctrl = new AbortController();
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const list = await Status.board(ctrl.signal);
        if (!active) return;
        const next = Array.isArray(list) ? list : [];
        const key = JSON.stringify(next.map((order) => [order.id, order.orderType, order.paymentStatus, order.fulfillmentStatus]));
        if (key !== lastKey.current) { lastKey.current = key; setOrders(next); }
        updatedAt.current = new Date();
        setFailed(false);
      } catch (err) {
        if (active && err?.name !== "AbortError") setFailed(true);
      } finally {
        refreshing = false;
        if (active) setLoading(false);
      }
    };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => {
      active = false;
      ctrl.abort();
      clearInterval(timer);
    };
  }, []);

  const groups = useMemo(() => groupStatusOrders(orders), [orders]);
  const visibleColumns = COLUMNS.filter((col) => loading || groups[col.key].length > 0);
  useEffect(() => {
    const ids = new Set(groups.ready.map((order) => order.id));
    const previous = readyIds.current;
    readyIds.current = ids;
    if (!previous) return;
    const added = [...ids].filter((id) => !previous.has(id));
    if (!added.length) return;
    setFreshIds(new Set(added));
    const addedOrderNumbers = groups.ready
      .filter((order) => added.includes(order.id))
      .map((order) => `#${order.displayOrderNumber}`);
    setAnnouncement(`Order ${addedOrderNumbers.join(", ")} ${added.length > 1 ? "are" : "is"} ready`);
    clearTimeout(freshTimer.current);
    freshTimer.current = setTimeout(() => setFreshIds(new Set()), 4000);
  }, [groups.ready]);
  useEffect(() => () => clearTimeout(freshTimer.current), []);

  const toggleColumn = (key) => {
    setExpandedColumns(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const hasData = updatedAt.current !== null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="status-display">
        {failed && !loading && (
          <div role="status" className="status-connection">
            {hasData
              ? `Reconnecting... last updated ${clockTime(updatedAt.current)}`
              : "Can't reach the order system. Retrying..."}
          </div>
        )}
        <LayoutGroup>
          <main className="status-board">
            <AnimatePresence initial={false}>
              {visibleColumns.map((col) => (
                <Column
                  key={col.key}
                  col={col}
                  orders={groups[col.key]}
                  loading={loading}
                  freshIds={freshIds}
                  expanded={expandedColumns.has(col.key)}
                  onToggle={() => toggleColumn(col.key)}
                />
              ))}
            </AnimatePresence>
            {shouldShowEmptyBoard({ loading, failed, visibleColumnCount: visibleColumns.length }) && (
              <motion.p
                className="status-board-empty"
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
              >
                No active orders right now
              </motion.p>
            )}
          </main>
        </LayoutGroup>
        <p aria-live="polite" className="sr-only">{announcement}</p>
      </div>
    </MotionConfig>
  );
}
