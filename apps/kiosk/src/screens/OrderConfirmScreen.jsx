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
        {isQueued ? "Order saved offline — awaiting server confirmation." : "Order submitted successfully."}
      </h1>
      <p className="confirm-subtitle">
        {isQueued
          ? "This order is saved on this kiosk only. It has not been accepted by ERPNext or sent to the kitchen yet. When the connection returns, the server will verify item availability and current prices."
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
          <span>{isQueued ? "Estimated total (offline)" : "Total due"}</span>
          <span>{peso(total)}</span>
        </div>
        <p className="confirm-cashier-p">
          {isQueued ? (
            <>
              <strong>Status: Waiting for server confirmation</strong> — the final total and stock availability are not confirmed yet. The order may be repriced or rejected during synchronization.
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
                <strong>2.</strong> When the connection returns, the server checks current prices and stock before accepting the order.
              </li>
              <li>
                <strong>3.</strong> If accepted, this screen updates with the server order number and authoritative total. If rejected, review the message and ask staff for help.
              </li>
            </>
          ) : (
            <>
              <li>
                <strong>2.</strong> Head to <strong>Cashier Counter #1 or #2</strong> to pay by <strong>Cash</strong>. Card and E-Wallet options in this demo are simulations only; they do not contact a real provider or settle funds.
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
        {!isQueued && <span className="confirm-countdown">{countdown}s</span>}
      </button>
      <p className="confirm-refresh-note">
        {isQueued ? "This order stays in the local sync queue until the server accepts or rejects it." : "Screen resets automatically for the next guest"}
      </p>
    </>
    )}
    </section>
  );
}
