import assert from "node:assert/strict";
import test from "node:test";
import {
  groupStatusOrders,
  normalizePublicStatusOrders,
  shouldShowEmptyBoard,
} from "./statusBoard.js";

test("public status categories map into the board columns", () => {
  const orders = normalizePublicStatusOrders([
    { publicOrderNumber: "00001", category: "PAYMENT", version: 1 },
    { publicOrderNumber: "00002", category: "PREPARING", version: 2 },
    { publicOrderNumber: "00003", category: "READY", version: 3 }
  ]);
  const groups = groupStatusOrders(orders);

  assert.deepEqual(groups.payment.map((order) => order.id), ["00001"]);
  assert.deepEqual(groups.preparing.map((order) => order.id), ["00002"]);
  assert.deepEqual(groups.ready.map((order) => order.id), ["00003"]);
  assert.equal(groups.ready[0].displayOrderNumber, "00003");
});

test("failed status fetches never present an empty board as a successful no-orders state", () => {
  assert.equal(shouldShowEmptyBoard({ loading: false, failed: true, visibleColumnCount: 0 }), false);
  assert.equal(shouldShowEmptyBoard({ loading: false, failed: false, visibleColumnCount: 0 }), true);
  assert.equal(shouldShowEmptyBoard({ loading: true, failed: false, visibleColumnCount: 0 }), false);
});

test("invalid public status records fail rather than appearing as an empty board", () => {
  assert.throws(
    () => normalizePublicStatusOrders([{
      publicOrderNumber: "00001",
      category: "OTHER",
      version: 1
    }]),
    /invalid order/
  );
  assert.throws(() => normalizePublicStatusOrders(undefined), /orders array/);
  assert.throws(
    () => normalizePublicStatusOrders([{
      publicOrderNumber: "opaque-ref",
      category: "READY",
      version: 1
    }]),
    /invalid order/
  );
});
