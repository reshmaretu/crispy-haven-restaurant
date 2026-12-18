import test from "node:test";
import assert from "node:assert/strict";
import { mapAdapterRole } from "./auth.js";

test("only the dedicated Crispy Haven Application Admin role maps to admin capability", () => {
  assert.equal(mapAdapterRole(["All", "Guest", "Crispy Haven Application Admin"]), "administrator");
  assert.equal(mapAdapterRole(["Administrator"]), null);
  assert.equal(mapAdapterRole(["System Manager"]), null);
  assert.equal(mapAdapterRole(["Cashier"]), "cashier");
  assert.equal(mapAdapterRole(["Kitchen Staff"]), "kitchen_staff");
  assert.equal(mapAdapterRole(["Crispy Haven Application Admin", "Cashier"]), null);
});
