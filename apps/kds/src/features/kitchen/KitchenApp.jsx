import { useEffect, useMemo, useRef, useState } from "react";
import { DragDropProvider, useDraggable, useDroppable } from "@dnd-kit/react";
import { PointerSensor } from "@dnd-kit/dom";
import { CSS } from "@dnd-kit/utilities";
import { AnimatePresence, LayoutGroup, MotionConfig } from "motion/react";
import StaffHeader from "../../components/common/StaffHeader.jsx";
import StaffLoginModal from "../../components/ui/StaffLoginModal.jsx";
import { Auth, Orders } from "../../lib/api.js";
import { POLL_MS } from "../../lib/config.js";
import { getKdsActionLabel, getOrderAgeLabel } from "./kitchenUtils.js";
import "./kitchen.css";

const ORDER_STATES = ["received", "preparing", "ready"];
const CHECKLIST_INCOMPLETE_MESSAGE = "Cannot mark order READY. Complete all item checklists first.";

function hasIncompleteRequiredChecklist(order) {
  return (order?.items || []).some((item) =>
    (item.checklists || []).some((checklist) => checklist.isRequired && !checklist.isComplete)
  );
}

function getErrorMessage(error, fallback) {
  if (typeof error?.message === "string") return error.message;
  if (typeof error?.message?.message === "string") return error.message.message;
  if (typeof error?.data?.error?.message === "string") return error.data.error.message;
  return fallback;
}

function createIdempotencyKey() {
  return globalThis.crypto?.randomUUID?.()
    || `kds-reject-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function canTransitionTo(fromState, toState) {
  const validTransitions = {
    received: ["preparing"],
    preparing: ["ready"],
    ready: [],
  };
  return validTransitions[fromState]?.includes(toState) ?? false;
}

function toStateLabel(state) {
  const labels = { received: "Received", preparing: "Preparing", ready: "Ready" };
  return labels[state] ?? state;
}

// Confirmation modal title based on the transition being confirmed.
function getConfirmTitle(fromState, toState) {
  if (fromState === "received" && toState === "preparing") return "Prepare Order";
  if (fromState === "preparing" && toState === "ready") return "Ready Order";
  return `Move to ${toStateLabel(toState)}`;
}

function isOverdue(state, createdAt, now) {
  const minutes = Math.max(0, (now - new Date(createdAt || now).getTime()) / 60000);
  return (state === "received" && minutes > 3) || (state === "preparing" && minutes > 12);
}

function sortOrders(list) {
  return [...list].sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
}

function KdsOrderCard({ order, state, now, onAction, onReject, canReject, liftRect, dragTransform }) {
  const orderType = (order.orderType || "take-out").replace("-", " ");
  const ageLabel = getOrderAgeLabel(order.createdAt, now);
  const actionLabel = getKdsActionLabel(state);
  const isReady = state === "ready";
  const overdue = isOverdue(state, order.createdAt, now);
  const checklistItems = (order.items || []).flatMap((item) =>
    (item.checklists || []).map((checklist) => ({ ...checklist, itemName: item.name }))
  );
  const readyBlocked = state === "preparing" &&
    checklistItems.some((checklist) => checklist.isRequired && !checklist.isComplete);

  const { ref, isDragging } = useDraggable({
    id: order.id,
    data: { orderId: order.id, fromState: state, order },
    disabled: isReady,
  });

  const cardClasses = `kds-card kds-card--${state} ${overdue ? "kds-card--overdue" : ""} ${isDragging ? "kds-card--dragging" : ""}`;

  const liftedStyle = isDragging && liftRect
    ? {
        position: "fixed",
        top: liftRect.top,
        left: liftRect.left,
        width: liftRect.width,
        zIndex: 100,
        transform: CSS.Transform.toString(dragTransform),
        transition: "none",
      }
    : undefined;

  return (
    <article
      ref={ref}
      style={liftedStyle}
      className={cardClasses}
    >
      <div className="kds-card__top">
        <div className="kds-card__head">
          <strong className="kds-card__id">#{order.displayNumber || "—"}</strong>
          <span className={`kds-card__timer kds-card__timer--${state}`}>{ageLabel}</span>
        </div>
        <div className="kds-card__meta-row">
          <span className="kds-card__meta">{orderType}</span>
        </div>
      </div>
      <div className="kds-card__items">
        {order.items?.map((item) => (
          <div key={`${order.id}-${item.id}`} className="kds-card__item">
            <span>
              <strong className="kds-card__item-qty">{item.quantity}×</strong> {item.name}
            </span>
            {state === "preparing" && (item.checklists || []).map((checklist) => (
              <label key={checklist.id} className="kds-checklist-row" data-kds-no-drag>
                <input
                  type="checkbox"
                  checked={Boolean(checklist.isComplete)}
                  onChange={(event) => order.onChecklistChange?.(checklist.id, event.target.checked)}
                />
                <span>{checklist.taskLabel}</span>
              </label>
            ))}
          </div>
        ))}
      </div>
      {isReady ? (
        <div className="kds-card__pickup">
          <span className="kds-card__pickup-dot" aria-hidden="true" />
          <span>Awaiting Pick-up</span>
        </div>
      ) : (
        <div className="kds-card__actions">
          {state !== "ready" && (
            <button
              type="button"
              className="kds-action"
              data-kds-no-drag
              onClick={(e) => { e.stopPropagation(); onAction(order.id, state); }}
              disabled={isDragging}
              title={readyBlocked ? "Complete every required checklist item before marking this order READY" : undefined}
            >
              {actionLabel}
            </button>
          )}
          {canReject && (
            <button
              type="button"
              className="kds-cancel"
              data-kds-no-drag
              onClick={(e) => { e.stopPropagation(); onReject(order); }}
              disabled={isDragging}
            >
              Reject
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function KdsColumn({ state, orders, now, onAction, onReject, canReject, liftRects, dragTransform }) {
  const { ref, isDropTarget } = useDroppable({
    id: state,
    data: { state },
  });

  const columnTitles = { received: "Received", preparing: "Preparing", ready: "Ready" };
  const columnSubtitles = { received: "New queue", preparing: "In fryers & grill", ready: "Pass & counter" };

  return (
    <section ref={ref} className={`kds-column ${isDropTarget ? "kds-column--over" : ""}`}>
      <div className="kds-column-head">
        <div className="kds-column-head-left">
          <h2>{columnTitles[state]}</h2>
          <span className={`kds-column-count kds-column-count--${state}`}>{orders.length}</span>
        </div>
        <span className="kds-column-subtitle">{columnSubtitles[state]}</span>
      </div>
      <div className="kds-column-body">
        <LayoutGroup>
          {orders.map((order) => (
            <KdsOrderCard
              key={order.id}
              order={order}
              state={state}
              now={now}
              onAction={onAction}
              onReject={onReject}
              canReject={canReject}
              liftRect={liftRects[order.id]}
              dragTransform={dragTransform}
            />
          ))}
        </LayoutGroup>
      </div>
    </section>
  );
}

function ConfirmDialogCard({ order, state, onConfirm, onCancel }) {
  const items = order.items || [];
  const title = getConfirmTitle(order.fulfillmentStatus, state);
  const toLabel = toStateLabel(state);

  return (
    <div className="kds-modal-overlay" onClick={onCancel}>
      <div className="kds-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kds-modal-header">
          <div className="kds-modal-header-left">
            <h3>{title}</h3>
            <p>Move Order <span className="font-mono text-amber-400 font-bold">#{order.displayNumber || "—"}</span> to {toLabel}?</p>
          </div>
          <button className="kds-modal-close" onClick={onCancel}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path d="M6 18L18 6M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
            </svg>
          </button>
        </div>
        <div className="kds-modal-body">
          <div className="kds-modal-ticket">
            <div className="flex justify-between items-center text-xs font-semibold text-neutral-500 uppercase tracking-wider pb-1 border-b border-neutral-100">
              <span>Ticket Summary</span>
              <span className="font-mono text-neutral-800 font-bold">{order.orderType || "Dine In"}</span>
            </div>
            {/* Scrollable item list — invisible scrollbars, no visible scrollbar track. */}
            <div className="kds-modal-items" aria-label="Order items">
              {items.map((item) => (
                <div key={item.id} className="kds-modal-item">
                  <strong>{item.quantity}×</strong> {item.name}
                </div>
              ))}
              {items.length === 0 && <div className="kds-modal-item kds-modal-item--empty">No items</div>}
            </div>
          </div>
        </div>
        <div className="kds-modal-footer">
          <button className="kds-modal-btn kds-modal-btn--cancel" onClick={onCancel}>
            No
          </button>
          <button className="kds-modal-btn kds-modal-btn--confirm" onClick={onConfirm}>
            {title === "Ready Order" ? "Ready" : "Prepare"}
          </button>
        </div>
      </div>
    </div>
  );
}

function RejectOrderDialog({ order, reason, onReasonChange, onConfirm, onCancel, submitting }) {
  return (
    <div className="kds-modal-overlay" onClick={submitting ? undefined : onCancel}>
      <section
        className="kds-modal kds-reject-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kds-reject-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="kds-modal-header">
          <div className="kds-modal-header-left">
            <h3 id="kds-reject-title">Reject order?</h3>
            <p>Order <span className="font-mono font-bold">#{order.displayNumber || "—"}</span> will be rejected.</p>
          </div>
          <button type="button" className="kds-modal-close" onClick={onCancel} disabled={submitting} aria-label="Close reject dialog">
            ×
          </button>
        </header>
        <div className="kds-modal-body kds-reject-modal__body">
          <p className="muted">ERPNext records the reason and checks the order state before rejecting it.</p>
          <label htmlFor="kds-reject-reason">Reason (required)</label>
          <textarea
            id="kds-reject-reason"
            value={reason}
            maxLength={500}
            onChange={(event) => onReasonChange(event.target.value)}
            rows={4}
          />
        </div>
        <footer className="kds-modal-footer">
          <button type="button" className="kds-modal-btn kds-modal-btn--cancel" onClick={onCancel} disabled={submitting}>
            Keep order
          </button>
          <button
            type="button"
            className="kds-modal-btn kds-modal-btn--confirm"
            onClick={onConfirm}
            disabled={submitting || !reason.trim()}
          >
            {submitting ? "Rejecting…" : "Reject order"}
          </button>
        </footer>
      </section>
    </div>
  );
}

function InvalidToast({ fromState, toState, dismissing, message }) {
  const sourceIndex = ORDER_STATES.indexOf(fromState);
  const targetIndex = ORDER_STATES.indexOf(toState);
  const skipsStage = targetIndex > sourceIndex + 1;
  const requiredState = ORDER_STATES[sourceIndex + 1];

  return (
    <div
      className={`kds-toast kds-toast--invalid ${dismissing ? "kds-toast--dismissing" : ""}`}
      role="alert"
      aria-live="assertive"
    >
      <span>⚠️</span>
      {message ? <p>{message}</p> : (
        <p>
          {skipsStage ? "Orders cannot skip stages. Move to" : "Orders cannot move backwards from"}{" "}
          <strong className="underline decoration-red-400 font-semibold">
            {toStateLabel(skipsStage ? requiredState : fromState)}
          </strong>
          {skipsStage ? " before marking " : " to "}
          <strong className="underline decoration-red-400 font-semibold">{toStateLabel(toState)}</strong>.
        </p>
      )}
    </div>
  );
}

function OrderHistoryDialog({ orders, onClose }) {
  const historyOrders = [...orders].sort(
    (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  );

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === "Escape") onClose();
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="kds-modal-overlay" onClick={onClose}>
      <section
        className="kds-modal kds-history-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kds-history-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="kds-history-header">
          <div>
            <h2 id="kds-history-title">Order History</h2>
            <p>Recent orders and their current status</p>
          </div>
          <button type="button" className="kds-modal-close" onClick={onClose} aria-label="Close order history">
            ×
          </button>
        </header>
        <div className="kds-history-list" aria-label="Historical orders">
          {historyOrders.length === 0 ? (
            <p className="kds-history-empty">No orders to show yet.</p>
          ) : historyOrders.map((order) => {
            const parsedCreatedAt = order.createdAt ? new Date(order.createdAt) : null;
            const createdAt = parsedCreatedAt && !Number.isNaN(parsedCreatedAt.getTime())
              ? parsedCreatedAt
              : null;
            const timeLabel = createdAt
              ? createdAt.toLocaleString()
              : "Time unavailable";
            const paidAt = order.paidAt ? new Date(order.paidAt) : null;
            const paidTimeLabel = paidAt && !Number.isNaN(paidAt.getTime())
              ? paidAt.toLocaleString()
              : null;
            const itemCount = (order.items || []).reduce((total, item) => total + (Number(item.quantity) || 0), 0);

            return (
              <article className="kds-history-entry" key={order.id}>
                <div className="kds-history-entry-heading">
                  <strong>Order #{order.displayNumber || "—"}</strong>
                  <span className={`kds-history-status kds-history-status--${order.fulfillmentStatus}`}>
                    {toStateLabel(order.fulfillmentStatus)}
                  </span>
                </div>
                <time className="kds-history-time" dateTime={createdAt?.toISOString()}>
                  {timeLabel}
                </time>
                {paidAt && paidTimeLabel && (
                  <time className="kds-history-time" dateTime={paidAt.toISOString()}>
                    Paid {paidTimeLabel}
                  </time>
                )}
                <div className="kds-history-details">
                  <span>{(order.orderType || "Take-out").replace("-", " ")}</span>
                  <span>{itemCount} {itemCount === 1 ? "item" : "items"}</span>
                  <span>{order.paymentStatus || "Payment unknown"}</span>
                </div>
              </article>
            );
          })}
        </div>
        <footer className="kds-history-footer">
          Showing up to {historyOrders.length} recent orders
        </footer>
      </section>
    </div>
  );
}

export default function KdsApp() {
  const [user, setUser] = useState(Auth.user());
  const [orders, setOrders] = useState([]);
  const [historyOrders, setHistoryOrders] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loading, setLoading] = useState(Boolean(user));
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [rejectOrder, setRejectOrder] = useState(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectSubmitting, setRejectSubmitting] = useState(false);
  const [confirmOrder, setConfirmOrder] = useState(null);
  const [invalidToast, setInvalidToast] = useState(null);
  const [edgeGlowState, setEdgeGlowState] = useState(null);

  // The fulfillment state of the card currently being dragged, captured on drag
  // start so the bottom edge glow can colour itself by whether the hovered
  // column is a legal target (green) or an invalid skip (red).
  const [draggedFromState, setDraggedFromState] = useState(null);

  // Viewport rect of each card captured at drag start, keyed by order id. Used to
  // anchor the lifted (position: fixed) card at its exact grab position so it
  // separates from its column immediately instead of waiting for a state tick.
  const [liftRects, setLiftRects] = useState({});
  const [dragTransform, setDragTransform] = useState({ x: 0, y: 0 });
  const feedbackTimerRef = useRef(null);
  const refreshOrdersRef = useRef(null);
  const refreshSequenceRef = useRef(0);
  const rejectAttemptRef = useRef(null);
  const sensors = useMemo(() => [
    PointerSensor.configure({
      preventActivation: (event) => {
        const target = event.target;
        return target instanceof Element && Boolean(target.closest("[data-kds-no-drag]"));
      },
    }),
  ], []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => () => clearTimeout(feedbackTimerRef.current), []);

  useEffect(() => {
    if (!user) {
      setOrders([]);
      setLoading(false);
      setError("");
      return;
    }
    let active = true;
    let refreshing = false;
    let refreshAgain = false;
    const refresh = async () => {
      if (refreshing) {
        refreshAgain = true;
        return;
      }
      refreshing = true;
      const requestSequence = ++refreshSequenceRef.current;
      try {
        const queue = await Orders.kitchenQueue();
        if (!active || requestSequence !== refreshSequenceRef.current) return;
        const list = queue.map((order) => ({
          id: order.orderId,
          displayNumber: order.displayOrderNumber,
          fulfillmentStatus: order.status === "Awaiting Kitchen"
            ? "received"
            : order.status === "Preparing"
              ? "preparing"
              : "ready",
          createdAt: order.createdAt,
          orderType: order.orderType,
          items: (order.items || []).map((item) => ({
            id: item.itemCode,
            name: item.itemName,
            quantity: item.quantity,
            checklists: item.checklists || []
          })),
          onChecklistChange: async (checklistId, isComplete) => {
            try {
              await Orders.updateChecklist(order.orderId, checklistId, isComplete);
              await refreshOrdersRef.current?.();
            } catch (err) {
              await refreshOrdersRef.current?.();
              setError(getErrorMessage(err, "Unable to update the checklist."));
            }
          }
        }));
        setHistoryOrders(list);
        setOrders(sortOrders(list.filter((order) => ORDER_STATES.includes(order.fulfillmentStatus))));
        setError("");
      } catch (err) {
        if (active && requestSequence === refreshSequenceRef.current) {
          setError(getErrorMessage(err, "Unable to refresh the kitchen board."));
        }
      } finally {
        if (active && requestSequence === refreshSequenceRef.current) setLoading(false);
        refreshing = false;
        if (active && refreshAgain) {
          refreshAgain = false;
          void refresh();
        }
      }
    };
    refreshOrdersRef.current = refresh;
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      active = false;
      refreshSequenceRef.current += 1;
      refreshOrdersRef.current = null;
      clearInterval(timer);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [user]);

  useEffect(() => {
    if (
      rejectOrder &&
      !rejectSubmitting &&
      !orders.some((order) => order.id === rejectOrder.id && order.fulfillmentStatus === "received")
    ) {
      setRejectOrder(null);
    }
  }, [orders, rejectOrder, rejectSubmitting]);

  const groups = useMemo(() => {
    return Object.fromEntries(
      ORDER_STATES.map((state) => [
        state,
        orders.filter((order) => order.fulfillmentStatus === state),
      ])
    );
  }, [orders]);

  // While a card is being dragged over a column, colour the bottom edge glow:
  // green for a legal next stage, red for an invalid skip. Null when not over
  // any column or when a confirm/invalid flow is already in progress.
  function handleColumnOver(hoveredState) {
    if (confirmOrder || invalidToast) return;
    // No glow when hovering the card's own column; only colour when moving to
    // a different stage (green = legal, red = invalid skip).
    if (!draggedFromState || !hoveredState || hoveredState === draggedFromState) {
      setEdgeGlowState(null);
      return;
    }
    setEdgeGlowState(canTransitionTo(draggedFromState, hoveredState) ? "valid" : "invalid");
  }

  function showInvalidToast(toast) {
    clearTimeout(feedbackTimerRef.current);
    setInvalidToast(toast);
    setEdgeGlowState("invalid");
    feedbackTimerRef.current = setTimeout(() => {
      setEdgeGlowState("invalid-dismissing");
      setInvalidToast((current) => current && { ...current, dismissing: true });
      feedbackTimerRef.current = setTimeout(() => {
        setInvalidToast(null);
        setEdgeGlowState(null);
      }, 700);
    }, 2200);
  }

  async function moveOrder(orderId, nextStatus) {
    try {
      await Orders.setFulfillment(orderId, nextStatus);
      setError("");
      await refreshOrdersRef.current?.();
      return true;
    } catch (err) {
      const message = getErrorMessage(err, "Unable to update this order.");
      await refreshOrdersRef.current?.();
      if (message === CHECKLIST_INCOMPLETE_MESSAGE) {
        showInvalidToast({ orderId, fromState: "preparing", toState: "ready", message });
      } else {
        setError(message);
      }
      return false;
    }
  }

  function handleDragStart({ operation }) {
    const source = operation.source;
    if (!source) return;

    clearTimeout(feedbackTimerRef.current);
    setInvalidToast(null);
    setDraggedFromState(source.data?.fromState ?? null);
    setEdgeGlowState(null);
    setDragTransform({ x: 0, y: 0 });
    const rect = source.element?.getBoundingClientRect();
    if (rect) {
      setLiftRects((prev) => ({
        ...prev,
        [source.id]: { top: rect.top, left: rect.left, width: rect.width },
      }));
    }
  }

  function handleDragMove({ operation }) {
    setDragTransform(operation.transform);
  }

  function handleDragOver({ operation }) {
    const targetState = operation.target?.data?.state;
    if (targetState) {
      handleColumnOver(targetState);
    } else {
      setEdgeGlowState(null);
    }
  }

  function handleDragEnd({ operation, canceled }) {
    const { source, target } = operation;

    if (source) {
      setLiftRects((prev) => {
        const next = { ...prev };
        delete next[source.id];
        return next;
      });
    }
    setDragTransform({ x: 0, y: 0 });
    setDraggedFromState(null);
    setEdgeGlowState(null);

    if (!source || canceled) return;

    const fromState = source.data?.fromState;
    const orderId = source.data?.orderId;
    if (!target || !fromState || !orderId || target.data?.state === fromState) return;

    const toState = target.data?.state;
    if (!toState) return;

    if (!canTransitionTo(fromState, toState)) {
      // Invalid skip (e.g. received -> ready): red bottom glow + top error toast.
      showInvalidToast({ orderId, fromState, toState });
      return;
    }

    const order = orders.find((item) => item.id === orderId);
    if (toState === "ready" && hasIncompleteRequiredChecklist(order)) {
      showInvalidToast({
        orderId,
        fromState,
        toState,
        message: CHECKLIST_INCOMPLETE_MESSAGE,
      });
      return;
    }

    // Valid transition: green bottom glow + confirmation modal.
    setConfirmOrder({ orderId, fromState, toState });
    setEdgeGlowState("valid");
  }

  async function handleConfirm() {
    if (!confirmOrder) return;
    const { orderId, toState } = confirmOrder;
    const order = orders.find((item) => item.id === orderId);
    if (toState === "ready" && hasIncompleteRequiredChecklist(order)) {
      setConfirmOrder(null);
      showInvalidToast({
        orderId,
        fromState: "preparing",
        toState: "ready",
        message: CHECKLIST_INCOMPLETE_MESSAGE,
      });
      return;
    }
    const moved = await moveOrder(orderId, toState);
    setConfirmOrder(null);
    if (moved) {
      setEdgeGlowState("valid-dismissing");
      feedbackTimerRef.current = setTimeout(() => setEdgeGlowState(null), 700);
    } else {
      setEdgeGlowState(null);
    }
  }

  function handleConfirmCancel() {
    if (!confirmOrder) return;
    setConfirmOrder(null);
    setEdgeGlowState("valid-dismissing");
    feedbackTimerRef.current = setTimeout(() => setEdgeGlowState(null), 700);
  }

  function openRejectDialog(order) {
    if (order.fulfillmentStatus !== "received") return;
    setRejectOrder(order);
    setRejectReason("");
  }

  async function submitRejectOrder() {
    if (!rejectOrder || rejectSubmitting || rejectOrder.fulfillmentStatus !== "received") return;
    const reason = rejectReason.trim();
    if (!reason || reason.length > 500) return;

    const fingerprint = JSON.stringify([rejectOrder.id, reason]);
    if (rejectAttemptRef.current?.fingerprint !== fingerprint) {
      rejectAttemptRef.current = { fingerprint, idempotencyKey: createIdempotencyKey() };
    }

    setRejectSubmitting(true);
    try {
      const result = await Orders.reject(rejectOrder.id, {
        reason,
        idempotencyKey: rejectAttemptRef.current.idempotencyKey
      });
      if (
        result?.orderId !== String(rejectOrder.id) ||
        result.status !== "Rejected" ||
        !Number.isFinite(Date.parse(result.updatedAt))
      ) {
        throw new Error("ERPNext did not confirm rejection of the order.");
      }
      rejectAttemptRef.current = null;
      setRejectOrder(null);
      setRejectReason("");
      setError("");
      await refreshOrdersRef.current?.();
    } catch (err) {
      await refreshOrdersRef.current?.();
      setError(getErrorMessage(err, "Unable to reject this order."));
    } finally {
      setRejectSubmitting(false);
    }
  }

  if (!user) {
    return (
      <StaffLoginModal
        title="Kitchen sign in"
        allowedRoles={["kitchen_staff"]}
        onAuthorized={setUser}
      />
    );
  }

  const reducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  return (
    <div className="kds-app">
      <StaffHeader
        title="Kitchen Display"
        tagline="Live order board"
        user={user}
        onOpenHistory={() => setHistoryOpen(true)}
        onSignOut={async () => {
          await Auth.logout();
          setUser(null);
        }}
      />

      <DragDropProvider
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
      >
        <MotionConfig reducedMotion="user">
          {error && (
            <div className="kds-error" role="status" aria-live="polite">{error}</div>
          )}

          {invalidToast && (
            <InvalidToast
              fromState={invalidToast.fromState}
              toState={invalidToast.toState}
              dismissing={invalidToast.dismissing}
              message={invalidToast.message}
            />
          )}

          <main className="kds-board">
            <LayoutGroup>
              {ORDER_STATES.map((state) => (
                <KdsColumn
                  key={state}
                  state={state}
                  orders={groups[state] || []}
                  now={now}
                  onAction={(orderId, currentState) => {
                    if (currentState === "ready") return;
                    const nextStatus = currentState === "received" ? "preparing" : "ready";
                    const order = orders.find((item) => item.id === orderId);
                    if (nextStatus === "ready" && hasIncompleteRequiredChecklist(order)) {
                      showInvalidToast({
                        orderId,
                        fromState: "preparing",
                        toState: "ready",
                        message: CHECKLIST_INCOMPLETE_MESSAGE,
                      });
                      return;
                    }
                    setConfirmOrder({ orderId, fromState: currentState, toState: nextStatus });
                  }}
                  onReject={openRejectDialog}
                  canReject={state === "received"}
                  liftRects={liftRects}
                  dragTransform={dragTransform}
                />
              ))}
            </LayoutGroup>
          </main>

          {/* Bottom edge glow: dark band at the bottom of the screen that grows into
              a green (valid) or red (invalid skip) top gradient while hovering a column. */}
          <div className={[
            "kds-edge-glow",
            edgeGlowState && `kds-edge-glow--${edgeGlowState.startsWith("valid") ? "valid" : "invalid"}`,
            edgeGlowState?.endsWith("-dismissing") && "kds-edge-glow--dismissing",
          ].filter(Boolean).join(" ")} />

          <AnimatePresence>
            {confirmOrder && (
              <ConfirmDialogCard
                order={orders.find((o) => o.id === confirmOrder.orderId)}
                state={confirmOrder.toState}
                onConfirm={handleConfirm}
                onCancel={handleConfirmCancel}
              />
            )}
          </AnimatePresence>
          {historyOpen && (
            <OrderHistoryDialog
              orders={historyOrders}
              onClose={() => setHistoryOpen(false)}
            />
          )}
          {rejectOrder && (
            <RejectOrderDialog
              order={rejectOrder}
              reason={rejectReason}
              onReasonChange={setRejectReason}
              onConfirm={submitRejectOrder}
              onCancel={() => { if (!rejectSubmitting) setRejectOrder(null); }}
              submitting={rejectSubmitting}
            />
          )}
        </MotionConfig>
      </DragDropProvider>
    </div>
  );
}
