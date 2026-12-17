import assert from "node:assert/strict";
import test from "node:test";
import { isUnpaidOrderExpired, parseUnpaidOrderTtlMinutes } from "./unpaid-order.js";

const now = Date.parse("2026-10-02T12:00:00.000Z");
const pending = { custom_ch_restaurant_status: "Awaiting Payment", custom_ch_expires_at_utc: "2026-10-02T12:00:00.000Z" };

test("unpaid orders expire at the stored UTC deadline", () => {
  assert.equal(isUnpaidOrderExpired(pending, now), true);
  assert.equal(isUnpaidOrderExpired({ ...pending, custom_ch_expires_at_utc: "2026-10-02T12:00:01.000Z" }, now), false);
});

test("non-pending and invalid-deadline orders do not expire", () => {
  assert.equal(isUnpaidOrderExpired({ ...pending, custom_ch_restaurant_status: "Awaiting Kitchen" }, now), false);
  assert.equal(isUnpaidOrderExpired({ ...pending, custom_ch_expires_at_utc: "bad" }, now), false);
});

test("TTL configuration is fixed at the approved 10 minutes", () => {
  assert.equal(parseUnpaidOrderTtlMinutes(undefined), 10);
  assert.equal(parseUnpaidOrderTtlMinutes("10"), 10);
  assert.throws(() => parseUnpaidOrderTtlMinutes("30"), /exactly 10/);
  assert.throws(() => parseUnpaidOrderTtlMinutes("10.5"), /exactly 10/);
});