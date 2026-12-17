import { useCallback, useEffect, useState } from "react";
import { Check, LoaderCircle, Smartphone, X } from "lucide-react";
import { Payments } from "../../lib/api.js";

const STATUS_TO_PAGE = {
  PENDING: "ready",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  EXPIRED: "expired",
  CANCELLED: "cancelled",
  ORDER_PAYMENT_RECORDED: "paymentRecorded",
  ORDER_CLOSED: "closed"
};

export default function WalletPhonePage() {
  const [status, setStatus] = useState("checking");
  const [error, setError] = useState("");
  const attemptId = decodeURIComponent(window.location.pathname.split("/").filter(Boolean).at(-1) || "");
  const capability = new URLSearchParams(window.location.hash.slice(1)).get("capability") || "";

  const checkStatus = useCallback(async () => {
    if (!attemptId || !/^[a-f0-9]{64}$/.test(capability)) {
      setError("This demo payment link is invalid or incomplete. Ask the Cashier to display a new QR code.");
      setStatus("invalid");
      return;
    }

    setError("");
    setStatus("checking");
    try {
      const result = await Payments.getEWalletDemoStatus(attemptId, capability);
      const nextStatus = STATUS_TO_PAGE[result?.state];
      if (!nextStatus) throw new Error("The payment status returned an unsupported result.");
      setStatus(nextStatus);
    } catch (requestError) {
      setError(requestError?.message || "The payment status could not be checked.");
      setStatus("error");
    }
  }, [attemptId, capability]);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  async function simulatePayment() {
    if (status !== "ready") return;
    setError("");
    setStatus("loading");
    try {
      const result = await Payments.submitEWalletDemoResult(attemptId, capability);
      if (result?.state === "SUCCEEDED") {
        setStatus("succeeded");
      } else if (result?.state === "FAILED") {
        setStatus("failed");
      } else {
        throw new Error("The payment attempt returned an unsupported result.");
      }
    } catch (requestError) {
      const message = requestError?.message || "The simulated payment could not be completed.";
      try {
        const current = await Payments.getEWalletDemoStatus(attemptId, capability);
        const nextStatus = STATUS_TO_PAGE[current?.state];
        if (!nextStatus) throw new Error("The payment status returned an unsupported result.");
        setStatus(nextStatus);
        if (nextStatus === "ready") setError(message);
      } catch {
        setError(message);
        setStatus("error");
      }
    }
  }

  const heading = {
    checking: "Checking payment",
    ready: "Payment session",
    loading: "Processing demo",
    succeeded: "Demo payment successful",
    failed: "Demo payment failed",
    expired: "QR payment expired",
    cancelled: "QR payment cancelled",
    paymentRecorded: "Order payment recorded",
    closed: "Payment link unavailable",
    invalid: "Invalid payment link",
    error: "Unable to verify payment"
  }[status];
  const statusMessage = {
    checking: "Checking whether this payment link is still active…",
    ready: error || "Continue to submit a simulated result for this Cashier-hosted payment attempt.",
    loading: "Confirming the simulated result with the Cashier system…",
    succeeded: "The simulated payment was confirmed. No provider was contacted.",
    failed: "The simulated payment was declined. The order remains unpaid.",
    expired: "This payment link has expired. Ask the Cashier to display a new QR code.",
    cancelled: "This payment attempt was cancelled. Ask the Cashier for a new QR code.",
    paymentRecorded: "The order already has a recorded payment. This payment link can no longer be used.",
    closed: "This order no longer accepts payment. Ask the Cashier for assistance.",
    invalid: error,
    error: error || "The payment status could not be checked."
  }[status];
  const paymentStatusLabel = {
    checking: "Checking",
    ready: "Pending confirmation",
    loading: "Processing",
    succeeded: "SIMULATED",
    failed: "FAILED — UNPAID",
    expired: "EXPIRED",
    cancelled: "CANCELLED",
    paymentRecorded: "PAYMENT RECORDED",
    closed: "UNAVAILABLE",
    invalid: "INVALID",
    error: "UNKNOWN"
  }[status];

  return (
    <main className="wallet-phone-page">
      <header className="wallet-phone-header">
        <img src="/brand/logo.png" alt="Crispy Haven" />
        <div><strong>Crispy Haven</strong><span>Simulated E-Wallet demo</span></div>
      </header>
      <section className="wallet-phone-card">
        <span className="wallet-phone-icon"><Smartphone aria-hidden="true" /></span>
        <p className="cashier-eyebrow">SIMULATED DEMO ONLY</p>
        <h1>
          {heading}
        </h1>
        <p className="wallet-phone-status" role="status" aria-live="polite">
          {statusMessage}
        </p>
        <dl className="wallet-phone-details">
          <div><dt>Attempt reference</dt><dd>{attemptId ? `${attemptId.slice(0, 8)}…` : "Unavailable"}</dd></div>
          <div><dt>Payment status</dt><dd>{paymentStatusLabel}</dd></div>
        </dl>
        {status === "succeeded" ? (
          <div className="wallet-phone-receipt" role="status">
            <Check size={20} aria-hidden="true" />
            <div><strong>Simulation complete</strong><span>No real payment was made. Cashier records the outcome.</span></div>
          </div>
        ) : status === "failed" ? (
          <div className="wallet-phone-receipt" role="status">
            <X size={20} aria-hidden="true" />
            <div><strong>Unpaid order</strong><span>The Cashier can offer another payment method.</span></div>
          </div>
        ) : ["expired", "cancelled", "paymentRecorded", "closed"].includes(status) ? (
          <div className="wallet-phone-receipt" role="status">
            <X size={20} aria-hidden="true" />
            <div><strong>Payment link inactive</strong><span>This QR code cannot submit another payment.</span></div>
          </div>
        ) : status === "ready" ? (
          <button
            type="button"
            className="wallet-phone-confirm"
            onClick={simulatePayment}
            disabled={status === "loading"}
          >
            {status === "loading"
              ? <><LoaderCircle size={18} aria-hidden="true" className="spin" /> Processing simulated payment</>
              : <><Check size={18} aria-hidden="true" /> Simulate payment</>}
          </button>
        ) : status === "error" ? (
          <button
            type="button"
            className="wallet-phone-confirm"
            onClick={checkStatus}
          >
            Check payment status again
          </button>
        ) : null}
        <p className="wallet-phone-disclaimer">
          Demonstration only — QRPH is visual branding. This Cashier-hosted QR does not contain a real QRPH, Maya, GCash, bank, or provider-payment payload.
        </p>
      </section>
    </main>
  );
}