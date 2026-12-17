/* =====================================================================
  Payment service and billing logic
  Server-authoritative payment computation. The client never calculates
  discounts or tax.
  ===================================================================== */

import { validPaymentIdempotencyKey, paymentFingerprint } from "./payment-idempotency.js";

/** Menu prices are VAT-inclusive (12%). Senior/PWD: VAT-exempt base, then 20% off the base. */
export function computeTotals(grossC, discountType) {
  const baseC = Math.round(grossC / 1.12);
  if (discountType === "NONE") {
    return { grossC, taxableC: baseC, vatC: grossC - baseC, vatExemptC: 0, discountC: 0, payableC: grossC };
  }
  const discountC = Math.round(baseC * 0.2);
  return { grossC, taxableC: 0, vatC: 0, vatExemptC: baseC, discountC, payableC: baseC - discountC };
}

const toCents = (n) => Math.round(Number(n) * 100);
const fromCents = (c) => c / 100;

export { toCents, fromCents };

/** Server-authoritative payment record. Throws HttpError(422) when cash is short. */
export function buildPayment({ total, paymentType, discountType, discountId, tendered }, HttpError) {
  const t = computeTotals(toCents(total), discountType);
  let tenderedC = 0;
  if (paymentType === "Cash") {
    tenderedC = toCents(tendered);
    if (!Number.isFinite(tenderedC) || tenderedC < t.payableC) {
      throw new HttpError(422, `Cash received must be at least ${fromCents(t.payableC).toFixed(2)}.`);
    }
  }
  return {
    paymentType,
    discounted: discountType !== "NONE",
    discountType,
    discountIdNumber: discountType === "NONE" ? "" : discountId,
    grossTotal: fromCents(t.grossC),
    taxableAmount: fromCents(t.taxableC),
    vatAmount: fromCents(t.vatC),
    vatExemptAmount: fromCents(t.vatExemptC),
    discountAmount: fromCents(t.discountC),
    netAmountPayable: fromCents(t.payableC),
    cashTendered: fromCents(tenderedC),
    changeDue: paymentType === "Cash" ? fromCents(tenderedC - t.payableC) : 0
  };
}

export function validateDiscount(discountType, discountId) {
  const type = String(discountType || "NONE");
  const id = String(discountId || "").trim();
  if (!["NONE", "SENIOR", "PWD"].includes(type)) return "Invalid discount type.";
  if (type !== "NONE" && !/^[A-Za-z0-9-]{6,}$/.test(id)) return "A valid discount ID number is required.";
  return null;
}

export { validPaymentIdempotencyKey, paymentFingerprint };
