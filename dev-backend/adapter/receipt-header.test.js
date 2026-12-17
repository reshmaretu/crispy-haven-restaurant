import assert from "node:assert/strict";
import test from "node:test";
import { receiptHeader } from "./receipt-header.js";

test("receipt header uses the cashier identity committed with payment", () => {
  const header = receiptHeader(
    { ch_order_no: "1052", ch_paid_at: "2026-10-02 12:00:00" },
    { cashier: "Original Cashier", cashierId: "cashier@example.local" }
  );

  assert.equal(header.cashier_name, "Original Cashier");
  assert.equal(header.cashier_id, "cashier@example.local");
  assert.equal(header.order_number, "1052");
  assert.equal(header.date_time, "2026-10-02T12:00:00Z");
});