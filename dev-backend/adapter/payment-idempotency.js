import { createHash } from "node:crypto";

export function validPaymentIdempotencyKey(value) {
  return /^[A-Za-z0-9._:-]{8,128}$/.test(String(value || ""));
}

export function paymentFingerprint({ paymentType, discountType, discountId, tendered }) {
  const normalizedTender = paymentType === "Cash" ? Math.round(Number(tendered) * 100) : 0;
  const canonical = JSON.stringify([
    String(paymentType),
    String(discountType),
    String(discountId || "").trim(),
    normalizedTender
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

export function canReplayPayment(payment, idempotencyKey, fingerprint) {
  return Boolean(
    payment
    && validPaymentIdempotencyKey(idempotencyKey)
    && payment.idempotencyKey === idempotencyKey
    && payment.requestFingerprint === fingerprint
  );
}