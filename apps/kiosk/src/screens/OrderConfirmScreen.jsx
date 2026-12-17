import { useEffect, useState } from "react";
import { ArrowRight, Check, Loader2, Phone, CreditCard, Wallet } from "lucide-react";
import { peso } from "../format.js";
import { SkeletonConfirm } from "../components/Skeleton.jsx";

export default function OrderConfirmScreen({
  result,
  orderType,
  tableNumber,
  itemCount,
  total,
  onNewOrder,
  isQueued = false,
  loading = false
}) {
  const [countdown, setCountdown] = useState(30);

  const orderNumber = isQueued
    ? "Pending sync"
    : result?.displayOrderNumber ?? result?.publicOrderNumber ?? result?.orderId ?? result?.orderNumber ?? result?.order_no ?? "—";
  const diningLabel =
    orderType === "dine-in"
      ? `Dine-In${tableNumber ? ` • Table ${tableNumber}` : ""}`
      : "Take-out";
  const isDineIn = orderType === "dine-in" || !orderType;
  const timeLabel = new Date().toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  });

  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown((c) => (c > 1 ? c - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <section className="confirm-section" aria-label="Order placed">
      {loading ? (
        <div className="skeleton-confirm" role="status" aria-label="Loading order confirmation" aria-busy="true">
          <SkeletonConfirm />
        </div>
      ) : (
        <>
      <div className="confirm-checkmark" aria-hidden="true">
        <Check size={32} strokeWidth={3} />
      </div>
      <h1 className="confirm-title">
        Order {isQueued ? "saved offline" : "submitted"} successfully.
      </h1>
      <p className="confirm-subtitle">
        {isQueued
          ? "Kong is offline. Your order is saved locally and will be sent to the kitchen when the connection returns."
          : "Please proceed to the cashier for payment."}
      </p>

      <div className="confirm-card">
        <h2>Your Order</h2>
        <div className="confirm-order-number">{isQueued ? orderNumber : `#${orderNumber}`}</div>
        <div className="confirm-order-meta">
          <span>{diningLabel}</span>
          <span>{timeLabel}</span>
        </div>
        <div className="confirm-line">
          <span>Items</span>
          <span>{itemCount}</span>
        </div>
        <div className="confirm-line">
          <span>Total due</span>
          <span>{peso(total)}</span>
        </div>
        <p className="confirm-cashier-p">
          {isQueued ? (
            <>
              <strong>Status: Queued (offline)</strong> — will sync to the kitchen when Kong is back online.
            </>
          ) : (
            <>
              <strong>Payment status: Unpaid</strong> — pay at the cashier counter.
            </>
          )}
        </p>
      </div>

      <div className="confirm-cashier">
        <p>Next steps</p>
        <ul>
          <li>
            <strong>1.</strong>{" "}
            {isQueued
              ? "Your public order number will appear after synchronization."
              : <>Take your order slip (number <strong>#{orderNumber}</strong>).</>}
          </li>
          {isQueued ? (
            <>
              <li>
                <strong>2.</strong> Wait for the connection to return — your order syncs to the kitchen automatically.
              </li>
              <li>
                <strong>3.</strong> Once synced, proceed to the cashier counter to pay ({isDineIn ? "Dine-In" : "Take-out"}).
              </li>
            </>
          ) : (
            <>
              <li>
                <strong>2.</strong> Head to <strong>Cashier Counter #1 or #2</strong> to settle via{' '}
                <strong>Cash</strong>, <strong>Card</strong>, or <strong>E-Wallet</strong>.
              </li>
              <li>
                <strong>3.</strong> Show this screen or quote your order number at the counter.
              </li>
            </>
          )}
        </ul>
        {isQueued ? null : (
          <p className="confirm-senior-note">
            <span className="confirm-senior-label">Senior Citizen / PWD:</span> Ask the cashier about discounts;
            they are unavailable in this test build until ERPNext tax and accounting are configured.
          </p>
        )}
      </div>

      <button
        type="button"
        className="btn btn--primary confirm-reset"
        onClick={onNewOrder}
      >
        <ArrowRight size={16} aria-hidden="true" />
        <span>Done • Start New Order</span>
        <span className="confirm-countdown">{countdown}s</span>
      </button>
      <p className="confirm-refresh-note">Screen resets automatically for the next guest</p>
    </>
    )}
    </section>
  );
}
