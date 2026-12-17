import assert from "node:assert/strict";
import test from "node:test";
import { canReplayPayment, paymentFingerprint, validPaymentIdempotencyKey } from "./payment-idempotency.js";

test("payment fingerprint normalizes equivalent peso values to centavos", () => {
  const base = { paymentType: "Cash", discountType: "NONE", discountId: "", tendered: 298 };
  assert.equal(paymentFingerprint(base), paymentFingerprint({ ...base, tendered: 298.001 }));
});

test("only an identical request with the original key can replay", () => {
  const key = "pay-attempt-0001";
  const request = { paymentType: "Cash", discountType: "NONE", discountId: "", tendered: 500 };
  const fingerprint = paymentFingerprint(request);
  const payment = { idempotencyKey: key, requestFingerprint: fingerprint };

  assert.equal(validPaymentIdempotencyKey(key), true);
  assert.equal(canReplayPayment(payment, key, fingerprint), true);
  assert.equal(canReplayPayment(payment, "pay-attempt-0002", fingerprint), false);
  assert.equal(canReplayPayment(payment, key, paymentFingerprint({ ...request, tendered: 200 })), false);
  assert.equal(validPaymentIdempotencyKey("short"), false);
});