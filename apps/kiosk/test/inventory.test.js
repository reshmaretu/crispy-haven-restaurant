import assert from "node:assert/strict";
import test from "node:test";
import { availableQuantity } from "../src/lib/inventory.js";

test("available non-stock items have no artificial quantity limit", () => {
  assert.equal(availableQuantity({ inStock: true, qtyAvailable: null }), Number.MAX_SAFE_INTEGER);
});

test("stock-managed items keep their available quantity and unavailable items stay blocked", () => {
  assert.equal(availableQuantity({ inStock: true, qtyAvailable: 4 }), 4);
  assert.equal(availableQuantity({ inStock: true, qtyAvailable: 0 }), 0);
  assert.equal(availableQuantity({ inStock: false, qtyAvailable: 4 }), 0);
  assert.equal(availableQuantity(undefined), 0);
});
