function formatCardNumber(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 16);
  return digits ? digits.match(/.{1,4}/g).join(" ") : "•••• •••• •••• ••••";
}

export default function CardPaymentVisual({ active = false, success = false, cardDetails = {} }) {
  return (
    <div className={`card-payment-visual ${active ? "is-active" : ""} ${success ? "is-success" : ""}`} aria-hidden="true">
      <div className="card-payment-orbit" />
      <div className="card-payment-shell">
        <div className="card-payment-face card-payment-front">
          <div className="card-payment-top">
            <span className="card-payment-chip" />
            <span className="card-payment-brand">CRISPY</span>
          </div>
          <div className="card-payment-number">{formatCardNumber(cardDetails.number)}</div>
          <div className="card-payment-meta">
            <span>{cardDetails.holder || "CARDHOLDER"}</span>
            <span>{cardDetails.expiry || "MM/YY"}</span>
          </div>
        </div>
        <div className="card-payment-face card-payment-back">
          <div className="card-payment-stripe" />
          <div className="card-payment-cvc">{cardDetails.cvc ? `CVC ${cardDetails.cvc}` : "CVC"}</div>
        </div>
      </div>
    </div>
  );
}
