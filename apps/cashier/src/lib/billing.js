// Ported from the adapter's computeTotals (server.js): integer centavos, round half up once per step.
// Menu prices are VAT-inclusive (12%). SENIOR/PWD: VAT-exempt base, then 20% off the base.
// The server recomputes everything; this is a display preview only.
export const DISCOUNT_TYPES = ["NONE", "SENIOR", "PWD"];

export const toCents = (pesos) => Math.round(Number(pesos) * 100);
export const fromCents = (c) => c / 100;
export const isValidDiscountId = (v) => /^[A-Za-z0-9-]{6,}$/.test(String(v ?? "").trim());

export function computeTotals(grossC, discountType = "NONE") {
  const baseC = Math.round(grossC / 1.12);
  if (discountType === "NONE") {
    return { grossC, taxableC: baseC, vatC: grossC - baseC, vatExemptC: 0, discountC: 0, payableC: grossC };
  }
  const discountC = Math.round(baseC * 0.2);
  return { grossC, taxableC: 0, vatC: 0, vatExemptC: baseC, discountC, payableC: baseC - discountC };
}

/** UI-facing preview in pesos. Discount only applies once the ID is valid. */
export function previewTotals(grossPesos, discountType = "NONE", discountId = "", tenderedPesos = 0) {
  const needsId = discountType !== "NONE";
  const discountValid = !needsId || isValidDiscountId(discountId);
  const t = computeTotals(toCents(grossPesos), needsId && discountValid ? discountType : "NONE");
  const tenderedC = toCents(tenderedPesos || 0);
  const netPayableC = t.payableC;
  const netPayable = fromCents(netPayableC);
  return {
    gross: fromCents(t.grossC),
    taxable: fromCents(t.taxableC),
    vat: fromCents(t.vatC),
    vatExempt: fromCents(t.vatExemptC),
    discount: fromCents(t.discountC),
    netPayable,
    netAmountPayable: netPayable,
    payable: netPayable,
    payableC: netPayableC,
    change: fromCents(Math.max(0, tenderedC - netPayableC)),
    cashEnough: tenderedC >= netPayableC,
    discountValid
  };
}
