import { ArrowUpRight, Activity } from "lucide-react";
import confetti from "canvas-confetti";
import { useEffect, useState } from "react";
import AppHeader from "../components/AppHeader.jsx";
import { useReducedMotion } from "../hooks/useReducedMotion.js";
import { KIOSK_CONFIRM_RETURN_MS } from "../lib/config.js";
import { peso } from "../lib/format.js";

export function AttractScreen({ onStart, motionEnabled, setMotionEnabled }) {
  return (
    <section className="screen attract-screen" aria-label="Start ordering" onClick={onStart}>
      <div className="attract-glow" /><div className="attract-grid" />
      <div className="attract-content">
        <div className="attract-header">
          <img className="attract-mark" src="/brand/logo.png" alt="Crispy Haven" />
          <button
            className={`motion-toggle ${motionEnabled ? "motion-toggle--on" : "motion-toggle--off"}`}
            onClick={(e) => { e.stopPropagation(); setMotionEnabled(!motionEnabled); }}
            aria-pressed={motionEnabled}
          >
            <Activity size={13} aria-hidden="true" className="motion-toggle-icon" />
            <span>{motionEnabled ? "Motion: On" : "Motion: Off"}</span>
            <span className="motion-dot" aria-hidden="true" />
          </button>
        </div>
        <p className="kiosk-eyebrow">Welcome to</p>
        <h1>Crispy Haven</h1>
        <p className="attract-tagline">Fresh meals. Great taste.</p>
        <button className="touch-start" onClick={(e) => { e.stopPropagation(); onStart(); }}>
          Touch to start <ArrowUpRight size={20} aria-hidden="true" />
        </button>
        <p className="attract-hint">Tap anywhere to begin your order</p>
      </div>
    </section>
  );
}

// BUG-002: no payment step. The order is already PENDING; payment happens at the cashier.
export function ConfirmScreen({ orderId, displayOrderNumber, orderType, tableNumber, total, itemsCount, onNewOrder, motionEnabled, setMotionEnabled }) {
  const [reducedMotion] = useReducedMotion();
  const [countdown, setCountdown] = useState(Math.ceil(KIOSK_CONFIRM_RETURN_MS / 1000));

  const diningLabel = orderType === "dine-in" ? `Dine-In${tableNumber ? ` • Table ${tableNumber}` : ""}` : "Take-out";
  const timeLabel = new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true });

  useEffect(() => {
    if (!motionEnabled) return;
    confetti({ particleCount: 150, spread: 100, origin: { y: 0.55 }, colors: ["#911d18", "#c53327", "#ee6d1c", "#ffb326"], reset: true });
  }, [motionEnabled]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setInterval(() => setCountdown((c) => (c > 1 ? c - 1 : 0)), 1000);
    return () => clearInterval(timer);
  }, [countdown]);

  return (
    <section className="screen confirm-screen" aria-label="Order placed">
      <AppHeader step="confirm" flat showClock={false} motionEnabled={motionEnabled} setMotionEnabled={setMotionEnabled} />
      <div className="confirm-content">
        <div className="confirm-checkmark">
          <svg className="confirm-check-svg" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" viewBox="0 0 24 24">
            <path className="confirm-check-path" d="M20 6L9 17L4 12" />
          </svg>
        </div>
        <p className="confirm-title">Order submitted successfully.</p>
        <p className="confirm-subtitle">Please proceed to the cashier for payment.</p>

        <div className="confirm-ticket">
          <span className="confirm-ticket-label">Order Number</span>
          <h1 className="confirm-order-id">#{displayOrderNumber || orderId}</h1>
          <div className="confirm-order-meta">
            <span>{diningLabel}</span>
            <span>{timeLabel}</span>
          </div>
          <div className="confirm-summary">
            <span>Order Summary</span>
            <span className="confirm-summary-total" style={{ fontWeight: 700 }}>{itemsCount} Items · {peso(total)}</span>
          </div>
          <div className="confirm-payment-status">
            <span>Payment Status: Unpaid (Pay at Counter)</span>
          </div>
        </div>

        <div className="confirm-next-steps">
          <h2>Next Steps</h2>
          <div className="confirm-steps-list">
            <div className="confirm-step">
              <span className="confirm-step-num">1</span>
              <p>Take your printed slip from below.</p>
            </div>
            <div className="confirm-step">
              <span className="confirm-step-num">2</span>
              <p>Head to <span className="confirm-counter">Cashier Counter #1 or #2</span> to pay by Cash. Card and E-Wallet options in this demo are simulations only and do not contact a real provider or settle funds.</p>
            </div>
          </div>
          <p className="confirm-senior-note"><span className="confirm-senior-label">Senior Citizen / PWD:</span> Ask the cashier about discounts; they are unavailable in this test build until ERPNext tax and accounting are configured.</p>
        </div>

        <button className="btn btn--primary confirm-reset" onClick={onNewOrder}>
          Done • Start New Order <span className="confirm-countdown">{countdown}s</span>
        </button>
        <p className="confirm-refresh-note">Screen resets automatically for next guest</p>
      </div>
    </section>
  );
}
