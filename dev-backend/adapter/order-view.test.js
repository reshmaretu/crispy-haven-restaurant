import assert from "node:assert/strict";
import test from "node:test";
import { publicPayment, toOrder, toPublicStatus } from "./order-view.js";

const order = {
  ch_order_no: "1052",
  ch_order_type: "take-out",
  ch_items: JSON.stringify([{ id: "burger", quantity: 1 }]),
  ch_total: "149",
  ch_payment_status: "paid",
  ch_fulfillment_status: "received",
  ch_payment_method: "Cash",
  ch_created_at: "2026-10-02T00:00:00.000Z",
  ch_paid_at: "2026-10-02T00:01:00.000Z",
  ch_payment: JSON.stringify({ paymentType: "Cash", cashTendered: 200, discountIdNumber: "PWD-123456" })
};

test("order view omits payment records unless explicitly authorized", () => {
  const view = toOrder(order);
  assert.equal(view.paymentStatus, "paid");
  assert.equal("payment" in view, false);
});

test("authorized cashier order view masks discount ID in payment record", () => {
  const view = toOrder({
    ...order,
    ch_payment: JSON.stringify({
      paymentType: "Cash",
      cashTendered: 200,
      discountIdNumber: "PWD-123456",
      idempotencyKey: "private-key-123",
      requestFingerprint: "private-fingerprint"
    })
  }, true);
  assert.equal(view.payment.cashTendered, 200);
  assert.equal(view.payment.discountIdNumber, "****3456");
  assert.equal("idempotencyKey" in view.payment, false);
  assert.equal("requestFingerprint" in view.payment, false);
});

test("public payment masks discount IDs without changing the stored value", () => {
  const payment = { discountIdNumber: "PWD-123456" };
  assert.equal(publicPayment(payment).discountIdNumber, "****3456");
  assert.equal(payment.discountIdNumber, "PWD-123456");
});

test("ERPNext app order records map to the Kiosk and Status Board view", () => {
  const view = toOrder({
    id: "SO-0001",
    order_type: "Dine-in",
    status: "Ready",
    payment_status: "ADVANCE_CONFIRMED",
    created_at: "2026-10-02 12:00:00",
    total: 149,
    items: [{ item_code: "CH-BURGER", item_name: "Chicken Burger", quantity: 1, rate: 149, amount: 149 }]
  });

  assert.equal(view.id, "SO-0001");
  assert.equal(view.orderType, "dine-in");
  assert.equal(view.fulfillmentStatus, "ready");
  assert.equal(view.paymentStatus, "advance_confirmed");
  assert.notEqual(view.paymentStatus, "paid");
  assert.equal(view.items[0].id, "CH-BURGER");
  assert.equal(view.createdAt, "2026-10-02T12:00:00Z");
});

test("simulation markers stay on internal order views and are excluded from public status", () => {
  const source = {
    id: "SO-DEMO-1",
    public_order_ref: "opaque-demo-ref",
    order_type: "Take-out",
    status: "Preparing",
    payment_status: "SIMULATED",
    simulated: true,
    simulation_label: "SIMULATED — NOT PROVIDER SETTLED",
    created_at: "2026-10-02 12:00:00",
    items: []
  };

  const internal = toOrder(source);
  const publicStatus = toPublicStatus(source);

  assert.equal(internal.paymentStatus, "paid");
  assert.equal(internal.simulated, true);
  assert.equal(internal.simulationLabel, "SIMULATED — NOT PROVIDER SETTLED");
  assert.equal("simulated" in publicStatus, false);
  assert.equal("simulationLabel" in publicStatus, false);
});

test("ERPNext order view only reports PAID when the backend supplies the verified PAID state", () => {
  const view = toOrder({
    id: "SO-0002",
    order_type: "Take-out",
    status: "Preparing",
    payment_status: "PAID",
    created_at: "2026-10-02 12:00:00",
    total: 149,
    items: []
  });
  assert.equal(view.paymentStatus, "paid");
});

test("public status exposes opaque order references and only approved active categories", () => {
  const statuses = [
    ["Awaiting Payment", "PAYMENT", "PENDING"],
    ["Awaiting Kitchen", "PREPARING", "SIMULATED"],
    ["Preparing", "PREPARING", "ADVANCE_CONFIRMED"],
    ["Ready", "READY", "PAID"]
  ];

  for (const [status, statusCategory, paymentStatus] of statuses) {
    const view = toPublicStatus({
      id: "SO-INTERNAL-001",
      public_order_ref: "opaque-public-ref",
      order_type: "Take-out",
      status,
      payment_status: paymentStatus,
      created_at: "2026-10-02 12:00:00",
      items: []
    });

    assert.equal(view.id, "opaque-public-ref");
    assert.equal(view.statusCategory, statusCategory);
    assert.notEqual(view.id, "SO-INTERNAL-001");
    assert.equal(view.paymentStatus, paymentStatus.toLowerCase());
  }
});

test("public status omits terminal or unreferenced orders", () => {
  assert.equal(toPublicStatus({
    id: "SO-INTERNAL-002",
    public_order_ref: "opaque-public-ref",
    status: "Completed"
  }), null);
  assert.equal(toPublicStatus({
    id: "SO-INTERNAL-003",
    status: "Ready"
  }), null);
});
