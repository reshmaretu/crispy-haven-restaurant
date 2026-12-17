import assert from "node:assert/strict";
import test from "node:test";
import { forbiddenPublicOrderField } from "./order-input.js";

test("public order fields allow only order data", () => {
  assert.equal(forbiddenPublicOrderField({
    orderType: "take-out",
    clientRef: "kiosk-attempt-123",
    items: [{ id: "burger", quantity: 1 }]
  }), null);
});

test("public order rejects payment, status, and calculated amount fields", () => {
  for (const field of [
    "paymentType", "paymentMethod", "paymentStatus", "payment_type", "payment_method", "payment_status",
    "is_discounted", "discounted", "fulfillmentStatus", "fulfillment_status", "discountType", "discountId",
    "discountIdNumber", "discount_type", "discount_id_number", "cashTendered", "cashReceived", "cash_tendered",
    "changeDue", "change_due", "grossTotal", "gross_total", "taxableAmount", "taxable_amount", "vatAmount",
    "vat_amount", "vatExemptAmount", "vat_exempt_sales", "vat_exempt_amount", "discountAmount", "discount_amount",
    "netAmountPayable", "net_amount_payable", "paidAt", "paid_at"
  ]) {
    assert.equal(forbiddenPublicOrderField({ orderType: "take-out", [field]: "Card" }), field);
  }
});